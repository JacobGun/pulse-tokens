import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { REPOSITORY_ROOT } from "../src/config.mjs";
import { assemblePrivateRelease } from "../src/figma/release-assembler.mjs";

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pulse-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const webSourceRoot = path.join(root, "web-source");
  const candidateSourceRoot = path.join(root, "candidate-source");
  fs.mkdirSync(webSourceRoot);
  fs.mkdirSync(candidateSourceRoot);
  const entries = [
    ["android", "android/values-night/colors.generated.xml", "android-xml", Buffer.from("night\r\n")],
    ["android", "android/values/colors.generated.xml", "android-xml", Buffer.from("day\n")],
    ["ios", "ios/PulseColors.xcassets/Contents.json", "xcassets-json", Buffer.from("{}\n")],
    ["ios", "ios/PulseColors.xcassets/example.colorset/Contents.json", "xcassets-json", Buffer.from('{"colors":[]}\n')],
    ["ios", "ios/PulseCornerRadius.generated.swift", "swift", Buffer.from("synthetic swift\n")],
    ["web", "web/index.css", "css", Buffer.from([0x40, 0x00, 0xff, 0x0d, 0x0a])],
    ["web", "web/src/mappings/pulse-m3-mapping.css", "css", Buffer.from("mapping\n")],
    ["web", "web/src/pulse-dark.css", "css", Buffer.from("dark\r\n")],
    ["web", "web/src/pulse-light.css", "css", Buffer.from("light\n")],
    ["web", "web/src/shape.css", "css", Buffer.from("shape\n")]
  ];
  const source = (platform, file) => path.join(
    platform === "web" ? webSourceRoot : candidateSourceRoot,
    ...(platform === "web" ? file.slice(4) : file).split("/")
  );
  for (const [platform, file, , bytes] of entries) {
    const target = source(platform, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  const artifacts = entries.map(([platform, file, format, bytes]) => ({
    platform, path: file, format, sha256: hash(bytes)
  }));
  const manifest = { schemaVersion: 1, releaseVersion: "0.1.0", sourceRevision: "1".repeat(40), artifacts };
  const allowedPaths = artifacts.map(({ path: file }) => file);
  const outputPath = path.join(root, "release");
  return {
    root, entries, source,
    options: { manifest, allowedPaths, webSourceRoot, candidateSourceRoot, outputPath }
  };
}

function outputFile(output, relative) {
  return path.join(output, ...relative.split("/"));
}

test("assembles all platforms deterministically, preserving exact bytes and manifest", (t) => {
  const { root, entries, options } = fixture(t);
  const second = path.join(root, "release-second");
  assert.deepEqual(assemblePrivateRelease(options), { outputPath: options.outputPath });
  assemblePrivateRelease({ ...options, allowedPaths: [...options.allowedPaths].reverse(), outputPath: second });
  for (const [, file, , bytes] of entries) {
    assert.deepEqual(fs.readFileSync(outputFile(options.outputPath, file)), bytes);
    assert.deepEqual(fs.readFileSync(outputFile(second, file)), bytes);
  }
  const expected = `${JSON.stringify(options.manifest, null, 2)}\n`;
  assert.equal(fs.readFileSync(path.join(options.outputPath, "manifest.json"), "utf8"), expected);
  assert.equal(fs.readFileSync(path.join(second, "manifest.json"), "utf8"), expected);
});

test("only reads explicitly selected paths; unrelated source siblings are not copied", (t) => {
  const { options } = fixture(t);
  fs.writeFileSync(path.join(options.webSourceRoot, "package.json"), "synthetic");
  fs.writeFileSync(path.join(options.webSourceRoot, "src", "typography.css"), "synthetic");
  fs.writeFileSync(path.join(options.candidateSourceRoot, "ios", "shape-report.json"), "synthetic");
  assemblePrivateRelease(options);
  assert.equal(fs.existsSync(path.join(options.outputPath, "web", "package.json")), false);
  assert.equal(fs.existsSync(path.join(options.outputPath, "web", "src", "typography.css")), false);
  assert.equal(fs.existsSync(path.join(options.outputPath, "ios", "shape-report.json")), false);
});

test("validates the manifest and exact inventory before accessing source paths", (t) => {
  const { options } = fixture(t);
  const invalidSources = { ...options, webSourceRoot: path.join(options.outputPath, "missing") };
  const badManifest = { ...options.manifest, schemaVersion: 2 };
  assert.throws(() => assemblePrivateRelease({ ...invalidSources, manifest: badManifest }), /schemaVersion/);
  assert.throws(() => assemblePrivateRelease({ ...invalidSources, allowedPaths: options.allowedPaths.slice(1) }), /exact allowlist/);
  const incomplete = { ...options.manifest, artifacts: options.manifest.artifacts.slice(1) };
  assert.throws(() => assemblePrivateRelease({ ...invalidSources, manifest: incomplete }), /exactly match/);
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("rejects missing files and checksum mismatches before creating output", (t) => {
  const { options, source } = fixture(t);
  const target = source("web", "web/index.css");
  fs.writeFileSync(target, "different");
  assert.throws(() => assemblePrivateRelease(options), /SHA-256 mismatch/);
  assert.equal(fs.existsSync(options.outputPath), false);
  fs.unlinkSync(target);
  assert.throws(() => assemblePrivateRelease(options), /ENOENT/);
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("rejects a missing or mismatched Web Dark source before creating output", (t) => {
  const { options, source } = fixture(t);
  const target = source("web", "web/src/pulse-dark.css");
  fs.writeFileSync(target, "different");
  assert.throws(() => assemblePrivateRelease(options), /Artifact SHA-256 mismatch: web\/src\/pulse-dark\.css/);
  assert.equal(fs.existsSync(options.outputPath), false);
  fs.unlinkSync(target);
  assert.throws(() => assemblePrivateRelease(options), (error) =>
    error.code === "ENOENT" && error.path === target
  );
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("rejects traversal, duplicate paths and excluded artifacts before accessing sources", (t) => {
  const { options } = fixture(t);
  for (const file of [
    "../web/index.css", "web\\index.css", "ios/shape-report.json", "web/src/typography.css"
  ]) {
    const artifact = { ...options.manifest.artifacts[0], path: file };
    const manifest = { ...options.manifest, artifacts: [artifact] };
    assert.throws(() => assemblePrivateRelease({ ...options, manifest, allowedPaths: [file] }),
      /safe normalized|not supported by the release policy/);
  }
  const duplicate = options.manifest.artifacts[0];
  assert.throws(() => assemblePrivateRelease({
    ...options,
    manifest: { ...options.manifest, artifacts: [duplicate, duplicate] },
    allowedPaths: [duplicate.path]
  }), /case-colliding artifact/);
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("rejects an existing output, repository output and output beneath a source root", (t) => {
  const { root, options } = fixture(t);
  fs.mkdirSync(options.outputPath);
  const sentinel = path.join(options.outputPath, "sentinel");
  fs.writeFileSync(sentinel, "keep");
  assert.throws(() => assemblePrivateRelease(options), /already exists/);
  assert.equal(fs.readFileSync(sentinel, "utf8"), "keep");
  assert.throws(() => assemblePrivateRelease({ ...options, outputPath: path.join(REPOSITORY_ROOT, "forbidden-release") }),
    /outside the repository/);
  assert.throws(() => assemblePrivateRelease({ ...options, outputPath: path.join(options.webSourceRoot, "release") }),
    /outside the selected source directories/);
  assert.throws(() => assemblePrivateRelease({ ...options, outputPath: `${root}${path.sep}uncreated${path.sep}..${path.sep}release` }),
    /without traversal/);
});

test("rejects junction escapes in selected source paths and output ancestors", (t) => {
  const { root, options } = fixture(t);
  const ios = path.join(options.candidateSourceRoot, "ios");
  const outside = path.join(root, "outside-ios");
  fs.renameSync(ios, outside);
  fs.symlinkSync(outside, ios, "junction");
  assert.throws(() => assemblePrivateRelease(options), /symlinks or junctions/);
  assert.equal(fs.existsSync(options.outputPath), false);
  fs.unlinkSync(ios);
  fs.renameSync(outside, ios);
  const link = path.join(root, "output-link");
  fs.symlinkSync(root, link, "junction");
  assert.throws(() => assemblePrivateRelease({ ...options, outputPath: path.join(link, "release") }), /symlinks or junctions/);
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("removes the newly created output when a write fails", (t) => {
  const { options } = fixture(t);
  const original = fs.writeFileSync;
  let writes = 0;
  try {
    fs.writeFileSync = (...args) => {
      writes += 1;
      if (writes === 2) throw new Error("Synthetic write failure");
      return original(...args);
    };
    assert.throws(() => assemblePrivateRelease(options), /Synthetic write failure/);
  } finally {
    fs.writeFileSync = original;
  }
  assert.equal(fs.existsSync(options.outputPath), false);
});

test("reports both the assembly and cleanup errors if rollback is blocked", (t) => {
  const { options } = fixture(t);
  const write = fs.writeFileSync;
  const remove = fs.rmSync;
  try {
    fs.writeFileSync = () => { throw new Error("Synthetic write failure"); };
    fs.rmSync = (...args) => {
      if (args[0] === options.outputPath) throw new Error("Synthetic cleanup failure");
      return remove(...args);
    };
    assert.throws(() => assemblePrivateRelease(options), (error) =>
      error instanceof AggregateError && /cleanup was incomplete/.test(error.message) &&
      error.errors.some((cause) => /Synthetic write failure/.test(cause.message)) &&
      error.errors.some((cause) => /Synthetic cleanup failure/.test(cause.message))
    );
  } finally {
    fs.writeFileSync = write;
    fs.rmSync = remove;
  }
});

test("rechecks output hashes and exact inventory, rolling back after validation failure", (t) => {
  const { options } = fixture(t);
  for (const failure of ["changed", "unexpected"]) {
    const original = fs.writeFileSync;
    let writes = 0;
    try {
      fs.writeFileSync = (...args) => {
        const result = original(...args);
        writes += 1;
        if (writes === options.manifest.artifacts.length + 1) {
          const target = failure === "changed"
            ? path.join(options.outputPath, "web", "index.css")
            : path.join(options.outputPath, "unexpected.txt");
          original(target, "synthetic");
        }
        return result;
      };
      assert.throws(() => assemblePrivateRelease(options), /Release output SHA-256 mismatch|unexpected file/);
    } finally {
      fs.writeFileSync = original;
    }
    assert.equal(fs.existsSync(options.outputPath), false);
  }
});

test("requires only source roots used by the selected manifest", (t) => {
  const { options } = fixture(t);
  const webArtifacts = options.manifest.artifacts.filter(({ platform }) => platform === "web");
  const manifest = { ...options.manifest, artifacts: webArtifacts };
  const allowedPaths = webArtifacts.map(({ path: file }) => file);
  assemblePrivateRelease({ ...options, manifest, allowedPaths, candidateSourceRoot: undefined });
  assert.equal(fs.existsSync(path.join(options.outputPath, "web", "index.css")), true);
  assert.equal(fs.existsSync(path.join(options.outputPath, "ios")), false);
});
