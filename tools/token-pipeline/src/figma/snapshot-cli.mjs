import fs from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";
import { REPOSITORY_ROOT } from "../config.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "./normalizer.mjs";

export function assertNoLinks(existingPath) {
  let current = path.resolve(existingPath);
  while (true) {
    const stats = fs.lstatSync(current);
    if (stats.isSymbolicLink()) throw new Error("Snapshot paths must not contain symlinks or junctions.");
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
}

function isWithin(parent, target) {
  const relative = path.relative(parent, target);
  return relative === "" || (
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

export function repositoryPaths() {
  try {
    const env = { ...process.env };
    for (const name of ["GIT_DIR", "GIT_WORK_TREE", "GIT_COMMON_DIR"]) delete env[name];
    const options = { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], windowsHide: true, env };
    const worktrees = execFileSync("git", ["-C", REPOSITORY_ROOT, "worktree", "list", "--porcelain", "-z"], options)
      .split("\0")
      .filter((entry) => entry.startsWith("worktree "))
      .map((entry) => entry.slice("worktree ".length));
    if (worktrees.length === 0) throw new Error("No repository worktrees found.");
    const common = execFileSync("git", ["-C", REPOSITORY_ROOT, "rev-parse", "--path-format=absolute", "--git-common-dir"], options)
      .replace(/\r?\n$/, "");
    if (!path.isAbsolute(common)) throw new Error("Git common directory is not absolute.");
    return [REPOSITORY_ROOT, ...worktrees, common].map((entry) => ({
      lexical: path.resolve(entry),
      canonical: fs.realpathSync(entry)
    }));
  } catch (error) {
    throw new Error("Unable to verify repository worktree locations.", { cause: error });
  }
}

export function validateSnapshotOutputPath(outputPath, protectedPaths) {
  if (typeof outputPath !== "string" || !path.isAbsolute(outputPath)) {
    throw new Error("An absolute snapshot output path is required.");
  }
  const output = path.resolve(outputPath);
  const parent = path.dirname(output);
  if (parent === path.parse(output).root) throw new Error("Snapshot output must not be in a filesystem root.");
  assertNoLinks(parent);
  if (!fs.statSync(parent).isDirectory()) throw new Error("Snapshot output directory must already exist.");
  const canonicalParent = fs.realpathSync(parent);
  const canonicalOutput = path.join(canonicalParent, path.basename(output));
  for (const protectedPath of protectedPaths) {
    if (
      isWithin(protectedPath.lexical, output) ||
      isWithin(protectedPath.canonical, canonicalOutput)
    ) {
      throw new Error("Snapshot output must be outside the repository and its worktrees.");
    }
  }
  try {
    fs.lstatSync(output);
  } catch (error) {
    if (error.code === "ENOENT") return { output, parent, canonicalParent };
    throw error;
  }
  throw new Error("Snapshot output already exists; refusing to overwrite it.");
}

function assertFiniteNumbers(value) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error("Export contains a non-finite numeric value.");
  }
  if (Array.isArray(value)) {
    for (const item of value) assertFiniteNumbers(item);
  } else if (value !== null && typeof value === "object") {
    for (const item of Object.values(value)) assertFiniteNumbers(item);
  }
}

function readInput(inputPath) {
  if (typeof inputPath !== "string" || !inputPath) throw new Error("An input export path is required.");
  const input = path.resolve(inputPath);
  assertNoLinks(input);
  if (!fs.statSync(input).isFile()) throw new Error("The input export must be a regular file.");
  const contents = fs.readFileSync(input, "utf8");
  try {
    return JSON.parse(contents);
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("The input export is not valid JSON.", { cause: error });
    throw error;
  }
}

export function createCandidateSnapshot(inputPath, outputPath) {
  const response = readInput(inputPath);
  try {
    validateExport(response);
  } catch (error) {
    throw new Error("Export validation failed; check configured collections, modes, values, and aliases.", { cause: error });
  }
  const normalized = normalizeLocalVariablesResponse(response);
  assertFiniteNumbers(normalized);
  const bytes = Buffer.from(serializeNormalizedVariables(normalized), "utf8");
  const checksum = createHash("sha256").update(bytes).digest("hex");
  const destination = validateSnapshotOutputPath(outputPath, repositoryPaths());
  const temporary = path.join(destination.parent, `.pulse-snapshot-${randomBytes(16).toString("hex")}.tmp`);
  let created = false;
  try {
    const fd = fs.openSync(temporary, "wx", 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const rechecked = validateSnapshotOutputPath(destination.output, repositoryPaths());
    if (rechecked.canonicalParent !== destination.canonicalParent) {
      throw new Error("Snapshot output directory changed during writing.");
    }
    fs.linkSync(temporary, destination.output);
  } finally {
    if (created) fs.unlinkSync(temporary);
  }
  return { outputPath: destination.output, sha256: checksum };
}

function main(args) {
  if (args.length !== 2) throw new Error("Usage: snapshot <input-export.json> <absolute-output.json>");
  const result = createCandidateSnapshot(args[0], args[1]);
  console.log("Candidate snapshot only; not approved for release.");
  console.log(`Output: ${result.outputPath}`);
  console.log(`SHA-256: ${result.sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Snapshot failed: ${error.message}`);
    process.exitCode = 1;
  }
}
