import test from "node:test";
import assert from "node:assert/strict";
import { validateReleaseManifest } from "../src/figma/release-manifest.mjs";

const hash = "a".repeat(64);
const paths = [
  ["android", "android/values-night/colors.generated.xml", "android-xml"],
  ["android", "android/values/colors.generated.xml", "android-xml"],
  ["ios", "ios/PulseColors.xcassets/Contents.json", "xcassets-json"],
  ["ios", "ios/PulseColors.xcassets/primaryColor.colorset/Contents.json", "xcassets-json"],
  ["ios", "ios/PulseCornerRadius.generated.swift", "swift"],
  ["web", "web/index.css", "css"],
  ["web", "web/src/mappings/pulse-m3-mapping.css", "css"],
  ["web", "web/src/pulse-light.css", "css"],
  ["web", "web/src/shape.css", "css"]
];

function fixture(entries = paths) {
  const artifacts = entries.map(([platform, path, format]) => ({ platform, path, format, sha256: hash }));
  return {
    manifest: { schemaVersion: 1, releaseVersion: "0.1.0", sourceRevision: "1".repeat(40), artifacts },
    allowlist: artifacts.map(({ path }) => path)
  };
}

test("validates the supported Web, iOS and Android paths and returns a deterministic copy", () => {
  const { manifest, allowlist } = fixture();
  const original = structuredClone(manifest);
  const allowedOriginal = [...allowlist];
  const result = validateReleaseManifest(manifest, allowlist);
  assert.deepEqual(result, original);
  assert.notStrictEqual(result, manifest);
  assert.notStrictEqual(result.artifacts[0], manifest.artifacts[0]);
  assert.deepEqual(validateReleaseManifest(manifest, [...allowlist].reverse()), result);
  assert.deepEqual(manifest, original);
  assert.deepEqual(allowlist, allowedOriginal);
  for (const platform of ["web", "ios", "android"]) {
    const subset = fixture(paths.filter(([name]) => name === platform));
    assert.deepEqual(validateReleaseManifest(subset.manifest, subset.allowlist), subset.manifest);
  }
});

test("accepts Web Dark without changing the existing RC.2 inventory", () => {
  const dark = ["web", "web/src/pulse-dark.css", "css"];
  const rc2 = fixture();
  rc2.manifest.releaseVersion = "0.1.0-rc.2";
  assert.deepEqual(validateReleaseManifest(rc2.manifest, rc2.allowlist), rc2.manifest);

  const rc3 = fixture([...paths.slice(0, 7), dark, ...paths.slice(7)]);
  rc3.manifest.releaseVersion = "0.1.0-rc.3";
  assert.deepEqual(validateReleaseManifest(rc3.manifest, rc3.allowlist), rc3.manifest);
});

test("enforces Web Dark platform, format, uniqueness and ordering", () => {
  const dark = ["web", "web/src/pulse-dark.css", "css"];
  const { manifest, allowlist } = fixture([dark]);
  for (const overrides of [{ platform: "ios" }, { format: "swift" }]) {
    const invalid = { ...manifest, artifacts: [{ ...manifest.artifacts[0], ...overrides }] };
    assert.throws(() => validateReleaseManifest(invalid, allowlist), /platform and format must match/);
  }
  assert.throws(() => validateReleaseManifest({
    ...manifest, artifacts: [manifest.artifacts[0], manifest.artifacts[0]]
  }, allowlist), /Duplicate or case-colliding artifact paths/);

  const unordered = fixture([["web", "web/src/pulse-light.css", "css"], dark]);
  assert.throws(() => validateReleaseManifest(unordered.manifest, unordered.allowlist), /ordered by path/);
  const unknown = fixture([["web", "web/src/pulse-unknown.css", "css"]]);
  assert.throws(() => validateReleaseManifest(unknown.manifest, unknown.allowlist), /not supported by the release policy/);
});

test("accepts SemVer prereleases and build metadata and full SHA-1 or SHA-256 revisions", () => {
  const { manifest, allowlist } = fixture();
  for (const version of ["0.0.0", "1.2.3-alpha.1+build.001", "2.0.0-0", "2.0.0-01a"]) {
    for (const revision of ["A".repeat(40), "b".repeat(64)]) {
      assert.equal(validateReleaseManifest({ ...manifest, releaseVersion: version, sourceRevision: revision }, allowlist).releaseVersion, version);
    }
  }
});

test("rejects malformed versions, revisions and schema versions", () => {
  const { manifest, allowlist } = fixture();
  for (const releaseVersion of ["v0.1.0", "1.2", "01.2.3", "1.2.3-01", "1.2.3+", "1.2.3\n", "", null]) {
    assert.throws(() => validateReleaseManifest({ ...manifest, releaseVersion }, allowlist), /semantic version/);
  }
  for (const sourceRevision of ["abc1234", "g".repeat(40), "a".repeat(40) + "\n", "a".repeat(41), null]) {
    assert.throws(() => validateReleaseManifest({ ...manifest, sourceRevision }, allowlist), /full Git commit SHA/);
  }
  assert.throws(() => validateReleaseManifest({ ...manifest, schemaVersion: "1" }, allowlist), /schemaVersion/);
});

test("requires exactly the manifest and artifact fields", () => {
  const { manifest, allowlist } = fixture();
  for (const field of Object.keys(manifest)) {
    const invalid = { ...manifest };
    delete invalid[field];
    assert.throws(() => validateReleaseManifest(invalid, allowlist), /exactly the required fields/);
  }
  assert.throws(() => validateReleaseManifest({ ...manifest, approvalStatus: "approved" }, allowlist), /exactly the required fields/);
  for (const field of Object.keys(manifest.artifacts[0])) {
    const invalid = structuredClone(manifest);
    delete invalid.artifacts[0][field];
    assert.throws(() => validateReleaseManifest(invalid, allowlist), /exactly the required fields/);
  }
  const artifact = { ...manifest.artifacts[0], extra: true };
  assert.throws(() => validateReleaseManifest({ ...manifest, artifacts: [artifact] }, allowlist), /exactly the required fields/);
  assert.throws(() => validateReleaseManifest({ ...manifest, artifacts: [] }, allowlist), /non-empty artifacts/);
  assert.throws(() => validateReleaseManifest({ ...manifest, artifacts: [manifest.artifacts[0], ,] }, [artifact.path]), /exactly the required fields/);
});

test("rejects unsupported platforms, formats and combinations", () => {
  const { manifest, allowlist } = fixture();
  for (const overrides of [
    { platform: "windows" },
    { format: "json" },
    { platform: "web" },
    { format: "css" }
  ]) {
    const invalid = structuredClone(manifest);
    Object.assign(invalid.artifacts[0], overrides);
    assert.throws(() => validateReleaseManifest(invalid, allowlist), /Unsupported artifact|platform and format/);
  }
});

test("rejects unsafe paths, including traversal, Windows names and embedded control characters", () => {
  const { manifest } = fixture([paths[3]]);
  for (const path of [
    "/web/index.css", "C:/web/index.css", "web\\index.css", "../web/index.css",
    "web/../index.css", "web/./index.css", "web//index.css", "web/index.css/",
    "web/.secret", "web/name. /file", "web/name./file", "web/CON/file",
    "ios/PulseColors.xcassets/CON.colorset/Contents.json",
    "ios/PulseColors.xcassets/name.colorset/Contents.json\n",
    `ios/PulseColors.xcassets/${"a".repeat(247)}.colorset/Contents.json`
  ]) {
    const invalid = structuredClone(manifest);
    invalid.artifacts[0].path = path;
    assert.throws(() => validateReleaseManifest(invalid, [path]), /safe normalized relative paths/);
  }
});

test("rejects private, temporary, experimental and typography paths even when allowlisted", () => {
  const { manifest } = fixture([paths[3]]);
  for (const path of [
    "snapshot.json", "web/config.json", "web/.env", "web/src/typography.css",
    "web/src/shape.css.tmp", "ios/xcassets-report.json", "ios/shape-report.json",
    "ios/PulseTypography.generated.swift", "ios/PulseColors.generated.swift",
    "ios/PulseColors.xcassets/primaryColor.colorset/provenance.json",
    "android/values/typography.generated.xml", "android/values/colors.hc.generated.xml"
  ]) {
    const invalid = structuredClone(manifest);
    invalid.artifacts[0].path = path;
    assert.throws(() => validateReleaseManifest(invalid, [path]), /safe normalized relative paths|not supported by the release policy/);
  }
});

test("requires the independently supplied exact allowlist with no duplicate paths", () => {
  const { manifest, allowlist } = fixture();
  assert.throws(() => validateReleaseManifest(manifest), /non-empty exact artifact path allowlist/);
  assert.throws(() => validateReleaseManifest(manifest, []), /non-empty exact artifact path allowlist/);
  assert.throws(() => validateReleaseManifest(manifest, [...allowlist, allowlist[0]]), /Duplicate or case-colliding allowlist/);
  assert.throws(() => validateReleaseManifest(manifest, allowlist.slice(1)), /not in the exact allowlist/);
  const subset = fixture([paths[0]]);
  assert.throws(() => validateReleaseManifest(subset.manifest, allowlist), /exactly match the artifact allowlist/);
  const colorset = "ios/PulseColors.xcassets/color.colorset/Contents.json";
  const sameName = "ios/PulseColors.xcassets/Color.colorset/Contents.json";
  assert.throws(() => validateReleaseManifest(subset.manifest, [colorset, sameName]), /case-colliding allowlist/);
});

test("rejects exact and case-insensitive artifact path collisions", () => {
  const lower = ["ios", "ios/PulseColors.xcassets/color.colorset/Contents.json", "xcassets-json"];
  const upper = ["ios", "ios/PulseColors.xcassets/Color.colorset/Contents.json", "xcassets-json"];
  const { manifest, allowlist } = fixture([upper]);
  for (const second of [upper, lower]) {
    const duplicate = fixture([second]).manifest.artifacts[0];
    assert.throws(() => validateReleaseManifest({ ...manifest, artifacts: [...manifest.artifacts, duplicate] }, allowlist), /case-colliding artifact/);
  }
});

test("rejects invalid hashes and unsorted artifacts", () => {
  const { manifest, allowlist } = fixture();
  for (const sha256 of ["", "A".repeat(64), "g".repeat(64), "a".repeat(63), "a".repeat(64) + "\n", null]) {
    const invalid = structuredClone(manifest);
    invalid.artifacts[0].sha256 = sha256;
    assert.throws(() => validateReleaseManifest(invalid, allowlist), /SHA-256/);
  }
  assert.throws(() => validateReleaseManifest({ ...manifest, artifacts: [...manifest.artifacts].reverse() }, allowlist), /ordered by path/);
});
