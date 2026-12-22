from contextlib import redirect_stderr, redirect_stdout
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock
import zipfile


SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "package-release.py"
spec = importlib.util.spec_from_file_location("package_release", SCRIPT)
packager = importlib.util.module_from_spec(spec)
spec.loader.exec_module(packager)


class PackageReleaseTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.source = self.root / "source"
        self.source.mkdir()
        self.content = b"synthetic tokens\n"
        (self.source / "web").mkdir()
        (self.source / "web" / "index.css").write_bytes(self.content)
        self.manifest = {
            "schemaVersion": 1,
            "releaseVersion": "0.1.0-rc.2",
            "sourceRevision": "a" * 40,
            "artifacts": [{
                "platform": "web",
                "path": "web/index.css",
                "format": "css",
                "sha256": hashlib.sha256(self.content).hexdigest(),
            }],
        }
        self.write_manifest()

    def write_manifest(self):
        raw = (json.dumps(self.manifest, indent=2) + "\n").encode()
        (self.source / "manifest.json").write_bytes(raw)
        self.manifest_hash = hashlib.sha256(raw).hexdigest()

    def package(self, name="output"):
        return packager.package(self.source, self.root / name, self.manifest_hash)

    def test_reproducible_archive_and_checksum(self):
        first_name, first_hash = self.package("first")
        second_name, second_hash = self.package("second")
        self.assertEqual((first_name, first_hash), (second_name, second_hash))
        first = self.root / "first" / first_name
        self.assertEqual(first.read_bytes(), (self.root / "second" / second_name).read_bytes())
        self.assertEqual(
            (self.root / "first" / "SHA256SUMS.txt").read_text(),
            f"{first_hash}  {first_name}\n",
        )
        with zipfile.ZipFile(first) as archive:
            self.assertEqual(archive.namelist(), ["manifest.json", "web/index.css"])
            for entry in archive.infolist():
                self.assertEqual(entry.date_time, (1980, 1, 1, 0, 0, 0))
                self.assertEqual(entry.compress_type, zipfile.ZIP_STORED)

    def test_invalid_manifest_is_rejected(self):
        for field, value in [
            ("schemaVersion", 2),
            ("releaseVersion", "../bad"),
            ("sourceRevision", "short"),
        ]:
            with self.subTest(field=field):
                original = self.manifest[field]
                self.manifest[field] = value
                self.write_manifest()
                with self.assertRaisesRegex(packager.PackagingError, "Invalid release manifest"):
                    self.package()
                self.assertFalse((self.root / "output").exists())
                self.manifest[field] = original

    def test_traversal_artifact_path_is_rejected(self):
        self.manifest["artifacts"][0]["path"] = "../outside"
        self.write_manifest()
        with self.assertRaisesRegex(packager.PackagingError, "Artifact paths must be safe normalized relative paths"):
            self.package()
        self.assertFalse((self.root / "output").exists())

    def test_duplicate_artifact_path_is_rejected(self):
        self.manifest["artifacts"].append(self.manifest["artifacts"][0].copy())
        self.write_manifest()
        with self.assertRaisesRegex(packager.PackagingError, "Duplicate or case-colliding allowlist paths"):
            self.package()
        self.assertFalse((self.root / "output").exists())

    def test_unsupported_artifact_platform_is_rejected(self):
        self.manifest["artifacts"][0]["platform"] = "unsupported"
        self.write_manifest()
        with self.assertRaisesRegex(packager.PackagingError, "Unsupported artifact platform"):
            self.package()
        self.assertFalse((self.root / "output").exists())

    def test_missing_extra_and_modified_files_fail(self):
        artifact = self.source / "web" / "index.css"
        for change in ("modified", "missing", "extra"):
            with self.subTest(change=change):
                if change == "modified":
                    artifact.write_bytes(b"changed")
                elif change == "missing":
                    artifact.unlink()
                else:
                    (self.source / "extra").write_bytes(b"extra")
                with self.assertRaises(packager.PackagingError):
                    self.package()
                self.assertFalse((self.root / "output").exists())
                artifact.write_bytes(self.content)
                if (self.source / "extra").exists():
                    (self.source / "extra").unlink()

    def test_rejects_symbolic_link(self):
        artifact = self.source / "web" / "index.css"
        artifact.unlink()
        target = self.root / "target"
        target.write_bytes(self.content)
        try:
            artifact.symlink_to(target)
        except OSError as error:
            self.skipTest(f"Creating symbolic links unavailable: {error}")
        with self.assertRaisesRegex(packager.PackagingError, "link or junction"):
            self.package()
        self.assertFalse((self.root / "output").exists())

    @unittest.skipUnless(os.name == "nt", "Windows junction test")
    def test_rejects_junction(self):
        target = self.root / "web-target"
        (self.source / "web").rename(target)
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(self.source / "web"), str(target)],
            capture_output=True,
        )
        if result.returncode:
            self.skipTest("Creating junctions is unavailable.")
        with self.assertRaisesRegex(packager.PackagingError, "link or junction"):
            self.package()
        self.assertFalse((self.root / "output").exists())

    def test_manifest_digest_and_existing_output_are_enforced(self):
        with self.assertRaisesRegex(packager.PackagingError, "Manifest SHA-256"):
            packager.package(self.source, self.root / "output", "0" * 64)
        output = self.root / "output"
        output.mkdir()
        marker = output / "keep"
        marker.write_text("unchanged")
        with self.assertRaisesRegex(packager.PackagingError, "already exists"):
            self.package()
        self.assertEqual(marker.read_text(), "unchanged")

    def test_post_extraction_failure_leaves_no_output(self):
        with mock.patch.object(packager, "verify_zip", side_effect=packager.PackagingError("bad extraction")):
            with self.assertRaisesRegex(packager.PackagingError, "bad extraction"):
                self.package()
        self.assertFalse((self.root / "output").exists())

    def test_output_write_failure_removes_partial_output(self):
        real_open = Path.open

        def fail_sums(path, *args, **kwargs):
            if path.name == "SHA256SUMS.txt":
                raise OSError("simulated write failure")
            return real_open(path, *args, **kwargs)

        with mock.patch.object(Path, "open", fail_sums):
            with self.assertRaisesRegex(OSError, "simulated write failure"):
                self.package()
        self.assertFalse((self.root / "output").exists())

    def test_write_and_output_cleanup_failures_report_both_errors(self):
        real_open = Path.open
        write_error = OSError("simulated write failure")

        def fail_sums(path, *args, **kwargs):
            if path.name == "SHA256SUMS.txt":
                raise write_error
            return real_open(path, *args, **kwargs)

        errors = io.StringIO()
        with redirect_stderr(errors), mock.patch.object(Path, "open", fail_sums), \
                mock.patch.object(Path, "unlink", side_effect=PermissionError("simulated cleanup failure")):
            with self.assertRaises(OSError) as caught:
                self.package()
        self.assertIs(caught.exception, write_error)
        self.assertIn("simulated write failure", str(caught.exception))
        self.assertIn("simulated cleanup failure", errors.getvalue())

    def test_cli_reports_write_and_cleanup_failures_without_success(self):
        real_open = Path.open

        def fail_sums(path, *args, **kwargs):
            if path.name == "SHA256SUMS.txt":
                raise OSError("simulated write failure")
            return real_open(path, *args, **kwargs)

        errors, output = io.StringIO(), io.StringIO()
        args = [
            str(SCRIPT), "--source", str(self.source),
            "--output-dir", str(self.root / "output"),
            "--expected-manifest-sha256", self.manifest_hash,
        ]
        with redirect_stderr(errors), redirect_stdout(output), mock.patch.object(packager.sys, "argv", args), \
                mock.patch.object(Path, "open", fail_sums), \
                mock.patch.object(Path, "unlink", side_effect=PermissionError("simulated cleanup failure")):
            self.assertEqual(packager.main(), 1)
        self.assertIn("simulated write failure", errors.getvalue())
        self.assertIn("simulated cleanup failure", errors.getvalue())
        self.assertNotIn("Verified package", output.getvalue())

    def test_temporary_cleanup_failure_preserves_original_failure(self):
        real_temporary = tempfile.TemporaryDirectory

        class FailCleanup:
            def __init__(self, *args, **kwargs):
                self.temporary = real_temporary(*args, **kwargs)
                self.name = self.temporary.name

            def cleanup(self):
                self.temporary.cleanup()
                raise OSError("simulated temporary cleanup failure")

        verification_error = packager.PackagingError("simulated verification failure")
        errors = io.StringIO()
        with redirect_stderr(errors), mock.patch.object(packager.tempfile, "TemporaryDirectory", FailCleanup), \
                mock.patch.object(packager, "verify_zip", side_effect=verification_error):
            with self.assertRaises(packager.PackagingError) as caught:
                self.package()
        self.assertIs(caught.exception, verification_error)
        self.assertIn("simulated temporary cleanup failure", errors.getvalue())
        self.assertFalse((self.root / "output").exists())

    def test_temporary_cleanup_failure_prevents_success(self):
        real_temporary = tempfile.TemporaryDirectory

        class FailCleanup:
            def __init__(self, *args, **kwargs):
                self.temporary = real_temporary(*args, **kwargs)
                self.name = self.temporary.name

            def cleanup(self):
                self.temporary.cleanup()
                raise OSError("simulated temporary cleanup failure")

        with mock.patch.object(packager.tempfile, "TemporaryDirectory", FailCleanup):
            with self.assertRaisesRegex(OSError, "simulated temporary cleanup failure"):
                self.package()
        self.assertFalse((self.root / "output").exists())

    def test_extraction_detects_corrupt_artifact(self):
        manifest_bytes = (self.source / "manifest.json").read_bytes()
        archive = self.root / "bad.zip"
        packager.write_zip(archive, {"manifest.json": manifest_bytes, "web/index.css": b"wrong"})
        extracted = self.root / "extracted"
        extracted.mkdir()
        with self.assertRaisesRegex(packager.PackagingError, "Artifact SHA-256 mismatch"):
            packager.verify_zip(
                archive, {"manifest.json": manifest_bytes, "web/index.css": self.content},
                self.manifest, manifest_bytes, extracted,
            )

    def test_output_inside_source_or_repository_is_rejected(self):
        with self.assertRaisesRegex(packager.PackagingError, "outside"):
            packager.package(self.source, self.source / "output", self.manifest_hash)
        with self.assertRaisesRegex(packager.PackagingError, "outside"):
            packager.package(self.source, packager.ROOT / "output", self.manifest_hash)

    def test_registered_worktree_and_nested_directory_are_protected(self):
        worktree = self.root / "other-worktree"
        nested = worktree / "nested"
        nested.mkdir(parents=True)
        paths = json.dumps([str(packager.ROOT), str(worktree)]).encode()
        discovery = subprocess.CompletedProcess(args=["node"], returncode=0, stdout=paths, stderr=b"")
        with mock.patch.object(packager.subprocess, "run", return_value=discovery):
            for parent in (worktree, nested):
                with self.subTest(parent=parent), mock.patch.object(packager.tempfile, "TemporaryDirectory") as temp:
                    with self.assertRaisesRegex(packager.PackagingError, "outside"):
                        packager.package(self.source, parent / "output", self.manifest_hash)
                    temp.assert_not_called()
                    self.assertFalse((parent / "output").exists())

    def test_unavailable_or_unresolvable_worktrees_fail_before_staging(self):
        output = self.root / "output"
        failed = subprocess.CompletedProcess(args=["node"], returncode=1, stdout=b"", stderr=b"git failed")
        for failure in ("discovery", "missing"):
            with self.subTest(failure=failure), mock.patch.object(packager.tempfile, "TemporaryDirectory") as temp:
                if failure == "discovery":
                    patch = mock.patch.object(packager.subprocess, "run", return_value=failed)
                else:
                    patch = mock.patch.object(packager, "repository_paths", return_value=[self.root / "missing"])
                with patch:
                    with self.assertRaisesRegex(packager.PackagingError, "Unable to"):
                        packager.package(self.source, output, self.manifest_hash)
                temp.assert_not_called()
                self.assertFalse(output.exists())

    @unittest.skipUnless(os.name == "nt", "Windows path aliases")
    def test_windows_path_aliases_cannot_bypass_containment(self):
        for protected in (self.source, packager.ROOT):
            aliases = (Path(str(protected) + "."), Path(str(protected) + " "), Path(str(protected).swapcase()))
            for alias in aliases:
                with self.subTest(alias=alias), mock.patch.object(packager.tempfile, "TemporaryDirectory") as temp:
                    with self.assertRaisesRegex(packager.PackagingError, "outside"):
                        packager.package(self.source, alias / "output", self.manifest_hash)
                    temp.assert_not_called()
                    self.assertFalse((protected / "output").exists())

    @unittest.skipUnless(os.name == "nt", "Windows path aliases")
    def test_windows_output_name_with_trailing_dot_or_space_is_rejected(self):
        for name in ("output.", "output "):
            with self.subTest(name=name), mock.patch.object(packager.tempfile, "TemporaryDirectory") as temp:
                with self.assertRaisesRegex(packager.PackagingError, "dot or space"):
                    packager.package(self.source, self.root / name, self.manifest_hash)
                temp.assert_not_called()
                self.assertFalse((self.root / "output").exists())

    @unittest.skipUnless(os.name == "nt", "Windows junction test")
    def test_output_parent_junction_is_rejected_before_staging(self):
        alias = self.root / "source-junction"
        result = subprocess.run(
            ["cmd", "/c", "mklink", "/J", str(alias), str(self.source)],
            capture_output=True,
        )
        if result.returncode:
            self.skipTest("Creating junctions is unavailable.")
        with mock.patch.object(packager.tempfile, "TemporaryDirectory") as temp:
            with self.assertRaisesRegex(packager.PackagingError, "link or junction"):
                packager.package(self.source, alias / "output", self.manifest_hash)
            temp.assert_not_called()
        self.assertFalse((self.source / "output").exists())


if __name__ == "__main__":
    unittest.main()
