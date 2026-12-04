import fs from "node:fs";
import path from "node:path";

function isWithin(parentPath, candidatePath) {
  const relative = path.relative(parentPath, candidatePath);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

function isStrictDescendant(parentPath, candidatePath) {
  return parentPath !== candidatePath && isWithin(parentPath, candidatePath);
}

function canonicalizePath(candidatePath) {
  let existingPath = candidatePath;
  const suffix = [];

  while (true) {
    try {
      fs.lstatSync(existingPath);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parentPath = path.dirname(existingPath);
      if (parentPath === existingPath) {
        throw new Error(`Unable to resolve output path: ${candidatePath}`);
      }
      suffix.unshift(path.basename(existingPath));
      existingPath = parentPath;
    }
  }

  const existingStats = fs.statSync(existingPath);
  if (suffix.length > 0 && !existingStats.isDirectory()) {
    throw new Error(`Output path has a non-directory parent: ${existingPath}`);
  }

  return path.resolve(fs.realpathSync(existingPath), ...suffix);
}

export function resolveArtifactsRoot(projectRoot, configuredPath) {
  return path.resolve(projectRoot, configuredPath ?? "artifacts");
}

export function validateArtifactsRoot(projectRoot, outputPath) {
  const root = path.resolve(projectRoot);
  const output = path.resolve(root, outputPath);
  const canonicalRoot = canonicalizePath(root);
  const canonicalOutput = canonicalizePath(output);

  if (path.parse(output).root === output) {
    throw new Error(`Artifact output cannot be a filesystem root: ${output}`);
  }

  if (!isStrictDescendant(root, output)) {
    throw new Error(`Artifact output must be inside the project root: ${output}`);
  }

  if (!isStrictDescendant(canonicalRoot, canonicalOutput)) {
    throw new Error(`Artifact output must resolve inside the project root: ${output}`);
  }

  const protectedPaths = [
    "main_pulse_figma",
    "src",
    "scripts",
    "test",
    ".git"
  ].map((name) => {
    const protectedPath = path.resolve(root, name);
    return canonicalizePath(protectedPath);
  });

  if (
    protectedPaths.some((protectedPath) =>
      isWithin(protectedPath, canonicalOutput)
    )
  ) {
    throw new Error(`Artifact output overlaps a protected project path: ${output}`);
  }

  if (fs.existsSync(output) && !fs.statSync(output).isDirectory()) {
    throw new Error(`Artifact output is an existing file: ${output}`);
  }

  return output;
}
