import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PIPELINE_ROOT } from "../config.mjs";
import { validateArtifactsRoot } from "../core/artifact-path.mjs";
import { buildIosCandidates } from "./ios-candidate.mjs";

function existingStats(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function validateIosOutputPaths(pipelineRoot = PIPELINE_ROOT) {
  const root = path.resolve(pipelineRoot);
  const output = path.join(root, ".generated", "figma", "ios");
  validateArtifactsRoot(root, output);
  for (const parts of [
    [".generated"],
    [".generated", "figma"],
    [".generated", "figma", "ios"]
  ]) {
    const directory = path.join(root, ...parts);
    const stats = existingStats(directory);
    if (stats && (stats.isSymbolicLink() || !stats.isDirectory())) {
      throw new Error(`iOS candidate path must not contain links or non-directories: ${directory}`);
    }
  }
  const paths = [path.join(output, "PulseColors.generated.swift"), path.join(output, "report.json")];
  for (const file of paths) {
    if (existingStats(file)) throw new Error(`iOS candidate output already exists; refusing to overwrite: ${file}`);
  }
  return paths;
}

export function writeIosCandidates(result, pipelineRoot = PIPELINE_ROOT) {
  if (
    !result || !Array.isArray(result.files) || result.files.length !== 1 ||
    result.files[0]?.file !== "PulseColors.generated.swift" ||
    typeof result.files[0]?.swift !== "string" || !result.report
  ) {
    throw new Error("Invalid iOS candidate output.");
  }
  const report = `${JSON.stringify(result.report, null, 2)}\n`;
  validateIosOutputPaths(pipelineRoot);
  const output = path.join(path.resolve(pipelineRoot), ".generated", "figma", "ios");
  fs.mkdirSync(output, { recursive: true });
  const paths = validateIosOutputPaths(pipelineRoot);
  fs.writeFileSync(paths[0], result.files[0].swift, { encoding: "utf8", flag: "wx" });
  fs.writeFileSync(paths[1], report, { encoding: "utf8", flag: "wx" });
}

export function generateIosCandidates(inputPath, configurationPath) {
  if (typeof inputPath !== "string" || !inputPath) {
    throw new Error("An explicit Figma export JSON path is required.");
  }
  validateIosOutputPaths();
  const response = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const configuration = configurationPath ? JSON.parse(fs.readFileSync(configurationPath, "utf8")) : {};
  if (
    !configuration || typeof configuration !== "object" || Array.isArray(configuration) ||
    Object.keys(configuration).some((key) => !["modeMappingsByPulseMode", "requiredRoles", "roleMappings"].includes(key))
  ) {
    throw new Error("Invalid iOS candidate configuration.");
  }
  const result = buildIosCandidates(response, configuration);
  writeIosCandidates(result);
  return result.report;
}

function main(args) {
  if (args[0] !== "generate" || args.length < 2 || args.length > 3) {
    throw new Error("Usage: node tools/token-pipeline/src/figma/ios-cli.mjs generate <export.json> [configuration.json]");
  }
  const report = generateIosCandidates(args[1], args[2]);
  console.log("iOS Swift color candidates only; themes require explicit selection.");
  console.log(JSON.stringify(report.modes.map(({ themeId, colors }) => ({
    themeId, colorCount: colors.length
  })), null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`iOS candidate generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
