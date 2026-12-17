import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { assertNoLinks, repositoryPaths, validateSnapshotOutputPath } from "./snapshot-cli.mjs";
import { validateReleaseManifest } from "./release-manifest.mjs";

function isWithin(parent, target) {
  const relative = path.relative(parent, target);
  return relative === "" || (
    relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  );
}

function absolutePath(value, label) {
  if (
    typeof value !== "string" || !path.isAbsolute(value) ||
    value.split(/[\\/]/).includes("..")
  ) {
    throw new Error(`${label} must be an absolute path without traversal.`);
  }
  return path.resolve(value);
}

function sourceRoot(value, label) {
  const root = absolutePath(value, label);
  assertNoLinks(root);
  if (!fs.lstatSync(root).isDirectory()) throw new Error(`${label} must be an existing directory.`);
  return { root, canonical: fs.realpathSync(root) };
}

function assertSeparate(destination, roots) {
  const canonicalOutput = path.join(destination.canonicalParent, path.basename(destination.output));
  for (const { root, canonical } of roots) {
    if (isWithin(root, destination.output) || isWithin(canonical, canonicalOutput)) {
      throw new Error("Release output must be outside the selected source directories.");
    }
  }
}

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readArtifact(root, artifact) {
  const relative = artifact.platform === "web" ? artifact.path.slice("web/".length) : artifact.path;
  const file = path.join(root.root, ...relative.split("/"));
  if (!isWithin(root.root, file)) throw new Error("Artifact path escapes its source directory.");
  assertNoLinks(file);
  const before = fs.lstatSync(file, { bigint: true });
  if (!before.isFile()) throw new Error(`Artifact source is not a regular file: ${artifact.path}`);
  if (!isWithin(root.canonical, fs.realpathSync(file))) {
    throw new Error(`Artifact source escapes its source directory: ${artifact.path}`);
  }
  const fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  let bytes;
  try {
    const opened = fs.fstatSync(fd, { bigint: true });
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino) {
      throw new Error(`Artifact source changed while opening: ${artifact.path}`);
    }
    bytes = fs.readFileSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  if (sha256(bytes) !== artifact.sha256) throw new Error(`Artifact SHA-256 mismatch: ${artifact.path}`);
  return { path: artifact.path, bytes };
}

function writeExclusive(file, bytes) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, bytes);
  } finally {
    fs.closeSync(fd);
  }
}

function inspectOutput(output, manifest, allowedPaths, manifestBytes) {
  const expectedFiles = new Map(manifest.artifacts.map((artifact) => [artifact.path, artifact.sha256]));
  const expectedDirectories = new Set();
  for (const file of expectedFiles.keys()) {
    const parts = file.split("/");
    for (let index = 1; index < parts.length; index += 1) {
      expectedDirectories.add(parts.slice(0, index).join("/"));
    }
  }
  const foundFiles = new Set();
  function visit(directory, prefix = "") {
    assertNoLinks(directory);
    for (const entry of fs.readdirSync(directory)) {
      const relative = prefix ? `${prefix}/${entry}` : entry;
      const target = path.join(directory, entry);
      const stats = fs.lstatSync(target);
      if (stats.isSymbolicLink()) throw new Error("Release output contains a symlink or junction.");
      if (stats.isDirectory()) {
        if (!expectedDirectories.has(relative)) throw new Error("Release output contains an unexpected directory.");
        visit(target, relative);
      } else if (stats.isFile()) {
        if (relative === "manifest.json") {
          if (!fs.readFileSync(target).equals(manifestBytes)) throw new Error("Release manifest output mismatch.");
          const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
          validateReleaseManifest(parsed, allowedPaths);
        } else {
          const expected = expectedFiles.get(relative);
          if (!expected) throw new Error("Release output contains an unexpected file.");
          if (sha256(fs.readFileSync(target)) !== expected) throw new Error(`Release output SHA-256 mismatch: ${relative}`);
        }
        foundFiles.add(relative);
      } else {
        throw new Error("Release output contains a non-regular file.");
      }
    }
  }
  visit(output);
  if (foundFiles.size !== expectedFiles.size + 1 || !foundFiles.has("manifest.json")) {
    throw new Error("Release output is missing a manifest or artifact.");
  }
}

export function assemblePrivateRelease({ manifest, allowedPaths, webSourceRoot, candidateSourceRoot, outputPath }) {
  const validated = validateReleaseManifest(manifest, allowedPaths);
  const output = absolutePath(outputPath, "Release output");
  const protectedPaths = repositoryPaths();
  const destination = validateSnapshotOutputPath(output, protectedPaths);
  const needsWeb = validated.artifacts.some(({ platform }) => platform === "web");
  const needsCandidates = validated.artifacts.some(({ platform }) => platform !== "web");
  const web = needsWeb ? sourceRoot(webSourceRoot, "Web source root") : undefined;
  const candidates = needsCandidates ? sourceRoot(candidateSourceRoot, "Candidate source root") : undefined;
  const roots = [web, candidates].filter(Boolean);
  assertSeparate(destination, roots);
  const files = validated.artifacts.map((artifact) =>
    readArtifact(artifact.platform === "web" ? web : candidates, artifact)
  );
  const manifestBytes = Buffer.from(`${JSON.stringify(validated, null, 2)}\n`, "utf8");
  const rechecked = validateSnapshotOutputPath(output, repositoryPaths());
  if (rechecked.canonicalParent !== destination.canonicalParent) {
    throw new Error("Release output parent changed during validation.");
  }
  assertSeparate(rechecked, roots);

  let created = false;
  let identity;
  try {
    fs.mkdirSync(output, { mode: 0o700 });
    created = true;
    identity = fs.lstatSync(output, { bigint: true });
    const directories = new Set([output]);
    for (const file of files) {
      const parts = file.path.split("/");
      let directory = output;
      for (const part of parts.slice(0, -1)) {
        directory = path.join(directory, part);
        if (!directories.has(directory)) {
          fs.mkdirSync(directory, { mode: 0o700 });
          directories.add(directory);
        }
      }
      writeExclusive(path.join(directory, parts[parts.length - 1]), file.bytes);
    }
    writeExclusive(path.join(output, "manifest.json"), manifestBytes);
    inspectOutput(output, validated, allowedPaths, manifestBytes);
  } catch (error) {
    if (created) {
      try {
        assertNoLinks(path.dirname(output));
        const current = fs.lstatSync(output, { bigint: true });
        if (!identity || !current.isDirectory() || current.isSymbolicLink() ||
          current.dev !== identity.dev || current.ino !== identity.ino) {
          throw new Error("Release output changed before cleanup.");
        }
        fs.rmSync(output, { recursive: true });
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], "Release assembly failed and cleanup was incomplete.");
      }
    }
    throw error;
  }
  return { outputPath: output };
}
