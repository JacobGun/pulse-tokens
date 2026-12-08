import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateArtifactsRoot } from "../core/artifact-path.mjs";
import { PIPELINE_ROOT, CURRENT_CSS } from "../config.mjs";
import { buildFigmaWebCandidates, PULSE_COLOR_MODES } from "./web-candidate.mjs";

export const OUTPUT_DIRECTORY = path.join(PIPELINE_ROOT, ".generated", "figma", "web");

function existingStats(file) {
  try {
    return fs.lstatSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

export function validateCandidateOutputDirectory(outputDirectory = OUTPUT_DIRECTORY) {
  const output = path.resolve(outputDirectory);
  if (output !== path.resolve(OUTPUT_DIRECTORY)) {
    throw new Error("Figma candidate output must use the fixed .generated/figma/web directory.");
  }
  validateArtifactsRoot(PIPELINE_ROOT, output);
  let current = PIPELINE_ROOT;
  for (const component of [".generated", "figma", "web"]) {
    current = path.join(current, component);
    const stats = existingStats(current);
    if (stats && (stats.isSymbolicLink() || !stats.isDirectory())) {
      throw new Error(`Candidate output path must not contain links or non-directories: ${current}`);
    }
  }
  return [...PULSE_COLOR_MODES.map(({ file }) => path.join(output, file)), path.join(output, "report.json")];
}

export function validateCandidateOutputPaths(outputDirectory = OUTPUT_DIRECTORY) {
  const paths = validateCandidateOutputDirectory(outputDirectory);
  for (const fullPath of paths) {
    if (existingStats(fullPath)) {
      throw new Error(`Candidate output already exists; refusing to overwrite: ${fullPath}`);
    }
  }
  return paths;
}

export function generateFigmaWebCandidates(inputPath, mappingsPath) {
  if (typeof inputPath !== "string" || inputPath.length === 0) {
    throw new Error("An explicit Figma export JSON path is required.");
  }
  validateCandidateOutputPaths();
  const response = JSON.parse(fs.readFileSync(inputPath, "utf8"));
  const mappings = mappingsPath ? JSON.parse(fs.readFileSync(mappingsPath, "utf8")) : {};
  const currentCss = fs.readFileSync(CURRENT_CSS, "utf8");
  const { files, report } = buildFigmaWebCandidates(response, currentCss, {
    modeMappingsByPulseMode: mappings
  });
  fs.mkdirSync(OUTPUT_DIRECTORY, { recursive: true });
  const paths = validateCandidateOutputPaths();
  for (let index = 0; index < files.length; index += 1) {
    fs.writeFileSync(paths[index], files[index].css, { encoding: "utf8", flag: "wx" });
  }
  fs.writeFileSync(paths.at(-1), `${JSON.stringify(report, null, 2)}\n`, {
    encoding: "utf8",
    flag: "wx"
  });
  return report;
}

function main(args) {
  if (args[0] !== "generate" || args.length < 2 || args.length > 3) {
    throw new Error("Usage: node tools/token-pipeline/src/figma/web-cli.mjs generate <export.json> [mode-mappings.json]");
  }
  const report = generateFigmaWebCandidates(args[1], args[2]);
  const comparison = report.lightComparison;
  console.log("Figma color candidates only; not production parity approval.");
  console.log(JSON.stringify({
    outputDirectory: OUTPUT_DIRECTORY,
    modes: report.modes.map(({ file, modeId, declarationCount, aliases }) => ({
      file,
      modeId,
      declarationCount,
      aliasCount: aliases.length
    })),
    lightComparison: {
      candidateDeclarations: comparison.candidateDeclarations,
      currentDeclarations: comparison.currentDeclarations,
      sharedNames: comparison.sharedNames.length,
      textualMatches: comparison.textualMatchingNames.length,
      textualDifferences: comparison.textualDifferingNames.length,
      semanticMatches: comparison.semanticMatchingNames.length,
      semanticDifferences: comparison.semanticDifferingNames.length,
      candidateOnly: comparison.candidateOnlyNames.length,
      currentOnly: comparison.currentOnlyNames.length
    }
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Figma candidate generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
