import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PIPELINE_ROOT } from "../config.mjs";
import { validateArtifactsRoot } from "../core/artifact-path.mjs";
import { ANDROID_VIEW_FILES, buildAndroidViewsCandidates } from "./android-views-candidate.mjs";

function existingStats(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function validateAndroidViewsOutputPaths(pipelineRoot = PIPELINE_ROOT) {
  const root = path.resolve(pipelineRoot);
  const output = path.join(root, ".generated", "figma", "android-views");
  validateArtifactsRoot(root, output);
  for (const parts of [
    [".generated"],
    [".generated", "figma"],
    [".generated", "figma", "android-views"],
    [".generated", "figma", "android-views", "values"],
    [".generated", "figma", "android-views", "values-night"]
  ]) {
    const directory = path.join(root, ...parts);
    const stats = existingStats(directory);
    if (stats && (stats.isSymbolicLink() || !stats.isDirectory())) {
      throw new Error(`Android candidate path must not contain links or non-directories: ${directory}`);
    }
  }
  const paths = [
    ...ANDROID_VIEW_FILES.map(({ directory, file }) => path.join(output, directory, file)),
    path.join(output, "report.json")
  ];
  for (const file of paths) {
    if (existingStats(file)) throw new Error(`Android candidate output already exists; refusing to overwrite: ${file}`);
  }
  return paths;
}

export function writeAndroidViewsCandidates(result, pipelineRoot = PIPELINE_ROOT) {
  if (!result || !Array.isArray(result.files) || result.files.length !== ANDROID_VIEW_FILES.length || !result.report) {
    throw new Error("Invalid Android candidate output.");
  }
  for (const [index, expected] of ANDROID_VIEW_FILES.entries()) {
    const actual = result.files[index];
    if (!actual || actual.directory !== expected.directory || actual.file !== expected.file || typeof actual.xml !== "string") {
      throw new Error("Invalid Android candidate file list.");
    }
  }
  const report = `${JSON.stringify(result.report, null, 2)}\n`;
  validateAndroidViewsOutputPaths(pipelineRoot);
  const output = path.join(path.resolve(pipelineRoot), ".generated", "figma", "android-views");
  fs.mkdirSync(path.join(output, "values"), { recursive: true });
  fs.mkdirSync(path.join(output, "values-night"), { recursive: true });
  const paths = validateAndroidViewsOutputPaths(pipelineRoot);
  for (const [index, file] of result.files.entries()) {
    fs.writeFileSync(paths[index], file.xml, { encoding: "utf8", flag: "wx" });
  }
  fs.writeFileSync(paths.at(-1), report, { encoding: "utf8", flag: "wx" });
}

export function generateAndroidViewsCandidates(inputPath, configurationPath) {
  if (typeof inputPath !== "string" || !inputPath) {
    throw new Error("An explicit Figma export JSON path is required.");
  }
  validateAndroidViewsOutputPaths();
  const response = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const configuration = configurationPath ? JSON.parse(fs.readFileSync(configurationPath, "utf8")) : {};
  if (
    !configuration || typeof configuration !== "object" || Array.isArray(configuration) ||
    Object.keys(configuration).some((key) => !["modeMappingsByPulseMode", "requiredRoles", "roleMappings"].includes(key))
  ) {
    throw new Error("Invalid Android candidate configuration.");
  }
  const result = buildAndroidViewsCandidates(response, configuration);
  writeAndroidViewsCandidates(result);
  return result.report;
}

function main(args) {
  if (args[0] !== "generate" || args.length < 2 || args.length > 3) {
    throw new Error("Usage: node tools/token-pipeline/src/figma/android-views-cli.mjs generate <export.json> [configuration.json]");
  }
  const report = generateAndroidViewsCandidates(args[1], args[2]);
  console.log("Android Views color candidates only; contrast resources require explicit selection.");
  console.log(JSON.stringify(report.modes.map(({ themeId, directory, file, resources }) => ({
    themeId, directory, file, resourceCount: resources.length
  })), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Android candidate generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
