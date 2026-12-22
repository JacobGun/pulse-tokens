#!/usr/bin/env python3
"""Package an existing, independently identified private release bundle."""

import argparse
from contextlib import contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[3]
VALIDATOR = ROOT / "tools" / "token-pipeline" / "src" / "figma" / "release-manifest.mjs"
SNAPSHOT_CLI = ROOT / "tools" / "token-pipeline" / "src" / "figma" / "snapshot-cli.mjs"
HASH = re.compile(r"[0-9a-f]{64}\Z")


class PackagingError(Exception):
    pass


def digest(data):
    return hashlib.sha256(data).hexdigest()


def is_link(info):
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    )


def check_path(path):
    if not path.is_absolute() or ".." in path.parts:
        raise PackagingError(f"Path must be absolute and contain no traversal: {path}")
    for component in (path, *path.parents):
        if is_link(component.lstat()):
            raise PackagingError(f"Symbolic link or junction in path: {component}")


def repository_paths():
    script = """
import { pathToFileURL } from "node:url";
try {
  const { repositoryPaths } = await import(pathToFileURL(process.argv[2]).href);
  process.stdout.write(JSON.stringify(repositoryPaths().map(path => path.canonical)));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
"""
    try:
        result = subprocess.run(
            ["node", "--input-type=module", "-e", script, "package-release", str(SNAPSHOT_CLI)],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
    except OSError as error:
        raise PackagingError(f"Unable to discover repository worktrees: {error}") from error
    if result.returncode:
        detail = result.stderr.decode("utf-8", "replace").strip()
        raise PackagingError(f"Unable to discover repository worktrees: {detail}")
    try:
        paths = json.loads(result.stdout)
        if not isinstance(paths, list) or not paths or any(
            not isinstance(path, str) or not Path(path).is_absolute() for path in paths
        ):
            raise ValueError("Invalid repository paths.")
        return [Path(path) for path in paths]
    except (ValueError, UnicodeDecodeError) as error:
        raise PackagingError("Unable to resolve repository worktree locations.") from error


def validate_destination(source, output):
    check_path(source)
    if not source.is_dir():
        raise PackagingError("Source must be an existing directory.")
    if not output.is_absolute() or ".." in output.parts:
        raise PackagingError("Output directory must be an absolute path without traversal.")
    if os.name == "nt" and output.name.endswith((".", " ")):
        raise PackagingError("Output directory name must not end in a dot or space.")
    check_path(output.parent)
    if os.path.lexists(output):
        raise PackagingError(f"Output directory already exists: {output}")
    if not output.parent.is_dir():
        raise PackagingError("Output parent must be an existing directory.")

    try:
        parent = output.parent.resolve(strict=True)
        protected = [source.resolve(strict=True)]
        protected.extend(path.resolve(strict=True) for path in repository_paths())
        if any(not stat.S_ISDIR(path.stat().st_mode) for path in protected):
            raise OSError("A protected path is not a directory.")
        for ancestor in (parent, *parent.parents):
            if any(ancestor.samefile(path) for path in protected):
                raise PackagingError("Output directory must be outside the source, repository and worktrees.")
    except (OSError, RuntimeError) as error:
        raise PackagingError(f"Unable to resolve output containment safely: {error}") from error


def parse_manifest(raw, expected_hash):
    if not HASH.fullmatch(expected_hash):
        raise PackagingError("Expected manifest SHA-256 must be 64 lowercase hexadecimal characters.")
    if digest(raw) != expected_hash:
        raise PackagingError("Manifest SHA-256 does not match the expected value.")

    def unique_object(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise PackagingError(f"Duplicate manifest field: {key}")
            result[key] = value
        return result

    try:
        manifest = json.loads(raw, object_pairs_hook=unique_object)
    except (ValueError, UnicodeDecodeError) as error:
        raise PackagingError(f"Invalid manifest JSON: {error}") from error

    # Keep the release schema and supported artifact paths in one place.
    validator = """
import { pathToFileURL } from "node:url";
try {
  const { validateReleaseManifest } = await import(pathToFileURL(process.argv[1]).href);
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  const manifest = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const allowed = Array.isArray(manifest?.artifacts)
    ? manifest.artifacts.map(artifact => artifact?.path) : [];
  validateReleaseManifest(manifest, allowed);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
"""
    try:
        result = subprocess.run(
            ["node", "--input-type=module", "-e", validator, str(VALIDATOR)],
            input=raw,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
        )
    except FileNotFoundError as error:
        raise PackagingError("Node.js is required to validate the release manifest.") from error
    if result.returncode:
        raise PackagingError(f"Invalid release manifest: {result.stderr.decode('utf-8', 'replace').strip()}")
    return manifest


def read_bundle(root, manifest, manifest_bytes):
    expected = {item["path"]: item["sha256"] for item in manifest["artifacts"]}
    expected_dirs = set()
    for name in expected:
        parts = name.split("/")
        expected_dirs.update("/".join(parts[:index]) for index in range(1, len(parts)))
    files = {}

    def visit(directory, prefix=""):
        with os.scandir(directory) as entries:
            for entry in entries:
                name = f"{prefix}/{entry.name}" if prefix else entry.name
                info = entry.stat(follow_symlinks=False)
                if is_link(info):
                    raise PackagingError(f"Symbolic link or junction in bundle: {name}")
                if stat.S_ISDIR(info.st_mode):
                    if name not in expected_dirs:
                        raise PackagingError(f"Unexpected directory in bundle: {name}")
                    visit(entry.path, name)
                elif stat.S_ISREG(info.st_mode):
                    if name != "manifest.json" and name not in expected:
                        raise PackagingError(f"Unexpected file in bundle: {name}")
                    data = Path(entry.path).read_bytes()
                    if name == "manifest.json":
                        if data != manifest_bytes:
                            raise PackagingError("Manifest changed during packaging.")
                    elif digest(data) != expected[name]:
                        raise PackagingError(f"Artifact SHA-256 mismatch: {name}")
                    files[name] = data
                else:
                    raise PackagingError(f"Non-regular entry in bundle: {name}")

    visit(root)
    missing = (set(expected) | {"manifest.json"}) - files.keys()
    if missing:
        raise PackagingError(f"Missing bundle file: {sorted(missing)[0]}")
    return files


def write_zip(path, files):
    with zipfile.ZipFile(path, "x", compression=zipfile.ZIP_STORED) as archive:
        for name in sorted(files):
            entry = zipfile.ZipInfo(name, date_time=(1980, 1, 1, 0, 0, 0))
            entry.create_system = 3
            entry.external_attr = (stat.S_IFREG | 0o644) << 16
            entry.compress_type = zipfile.ZIP_STORED
            archive.writestr(entry, files[name])


def verify_zip(path, files, manifest, manifest_bytes, directory):
    with zipfile.ZipFile(path) as archive:
        entries = archive.infolist()
        if [entry.filename for entry in entries] != sorted(files):
            raise PackagingError("ZIP inventory or ordering does not match the manifest.")
        for entry in entries:
            if entry.is_dir() or entry.compress_type != zipfile.ZIP_STORED:
                raise PackagingError(f"Unexpected ZIP entry type: {entry.filename}")
            target = directory.joinpath(*entry.filename.split("/"))
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(entry) as source, target.open("xb") as destination:
                while chunk := source.read(1024 * 1024):
                    destination.write(chunk)
    read_bundle(directory, manifest, manifest_bytes)


@contextmanager
def temporary_package_directory(parent):
    temporary = tempfile.TemporaryDirectory(prefix=".pulse-package-", dir=parent)
    try:
        yield Path(temporary.name)
    except BaseException:
        try:
            temporary.cleanup()
        except OSError as cleanup_error:
            print(f"Temporary directory cleanup also failed: {cleanup_error}", file=sys.stderr)
        raise
    else:
        temporary.cleanup()


def package(source, output, expected_hash):
    validate_destination(source, output)

    manifest_path = source / "manifest.json"
    check_path(manifest_path)
    manifest_bytes = manifest_path.read_bytes()
    manifest = parse_manifest(manifest_bytes, expected_hash)
    files = read_bundle(source, manifest, manifest_bytes)
    zip_name = f"pulse-tokens-{manifest['releaseVersion']}.zip"

    created = []
    made_output = False
    completed = False
    try:
        with temporary_package_directory(output.parent) as temporary:
            archive = temporary / zip_name
            write_zip(archive, files)
            extraction = temporary / "extracted"
            extraction.mkdir()
            verify_zip(archive, files, manifest, manifest_bytes, extraction)
            zip_hash = digest(archive.read_bytes())
            sums = f"{zip_hash}  {zip_name}\n".encode("ascii")

            validate_destination(source, output)
            output.mkdir(mode=0o700)
            made_output = True
            target = output / zip_name
            os.rename(archive, target)
            created.append(target)
            sums_path = output / "SHA256SUMS.txt"
            with sums_path.open("xb") as handle:
                created.append(sums_path)
                handle.write(sums)
        completed = True
    finally:
        if made_output and not completed:
            try:
                for item in reversed(created):
                    item.unlink()
                output.rmdir()
            except OSError as cleanup_error:
                print(f"Output cleanup also failed: {cleanup_error}", file=sys.stderr)
    return zip_name, zip_hash


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument("--expected-manifest-sha256", required=True)
    args = parser.parse_args()
    try:
        name, checksum = package(args.source, args.output_dir, args.expected_manifest_sha256)
    except (PackagingError, OSError, zipfile.BadZipFile) as error:
        print(f"Packaging failed: {error}", file=sys.stderr)
        return 1
    print(f"Verified package: {args.output_dir / name}")
    print(f"SHA-256: {checksum}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
