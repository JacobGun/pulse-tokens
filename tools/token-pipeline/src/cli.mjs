import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  DIAGNOSTIC_CATEGORIES,
  buildThemeModel,
  hasTokenDiagnostics
} from "./core/theme-model.mjs";
import { validateArtifactsRoot } from "./core/artifact-path.mjs";
import { writeFile } from "./core/file-utils.mjs";
import {
  CANDIDATE_DIRECTORY,
  CANDIDATE_FILE,
  CURRENT_CSS,
  EXPECTED_DRIFT_COUNTS,
  HISTORICAL_INPUT,
  PIPELINE_ROOT,
  THEME_DEFINITION
} from "./config.mjs";
import {
  compareCssDeclarations,
  renderCandidateCss
} from "./emitters/web-candidate.mjs";

function buildHistoricalTheme() {
  if (!fs.existsSync(HISTORICAL_INPUT)) {
    throw new Error(`Historical fixture does not exist: ${HISTORICAL_INPUT}`);
  }

  const rawJson = JSON.parse(fs.readFileSync(HISTORICAL_INPUT, "utf8"));
  return buildThemeModel({
    filePath: HISTORICAL_INPUT,
    ...THEME_DEFINITION,
    rawJson
  });
}

function reportDiagnostics(theme) {
  const diagnostics = Object.fromEntries(
    DIAGNOSTIC_CATEGORIES.map((category) => [
      category,
      theme.diagnostics[category]
    ])
  );

  process.stdout.write(
    `Token diagnostics:\n${JSON.stringify(diagnostics, null, 2)}\n`
  );

  if (hasTokenDiagnostics(theme.diagnostics)) {
    throw new Error("Candidate generation stopped because diagnostics were reported.");
  }
}

function validateCandidateFile() {
  const outputDirectory = validateArtifactsRoot(
    PIPELINE_ROOT,
    CANDIDATE_DIRECTORY
  );
  const outputFile = path.resolve(outputDirectory, path.basename(CANDIDATE_FILE));
  const relativeFile = path.relative(outputDirectory, outputFile);

  if (
    relativeFile === "" ||
    relativeFile.startsWith("..") ||
    path.isAbsolute(relativeFile)
  ) {
    throw new Error(`Candidate file is outside the validated output directory: ${outputFile}`);
  }

  if (fs.existsSync(outputFile)) {
    const stats = fs.lstatSync(outputFile);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error(`Candidate output must be a regular file: ${outputFile}`);
    }
  }

  return outputFile;
}

export function generateCandidate() {
  const theme = buildHistoricalTheme();
  reportDiagnostics(theme);

  const outputFile = validateCandidateFile();
  const css = renderCandidateCss(theme);
  writeFile(outputFile, css);

  process.stdout.write(
    `Generated historical test candidate (not production output): ${outputFile}\n` +
      `Declarations: ${Object.keys(theme.tokenMap).length}\n`
  );
}

export function checkCandidateDrift() {
  const theme = buildHistoricalTheme();
  reportDiagnostics(theme);

  const candidateCss = renderCandidateCss(theme);
  const currentCss = fs.readFileSync(CURRENT_CSS, "utf8");
  const result = compareCssDeclarations(candidateCss, currentCss);
  const observed = Object.fromEntries(
    Object.keys(EXPECTED_DRIFT_COUNTS).map((key) => [key, result[key]])
  );

  process.stdout.write(
    "DRIFT CHECK ONLY — this is not semantic-parity approval.\n" +
      `${JSON.stringify({ ...result, baseline: observed }, null, 2)}\n`
  );

  for (const [key, expected] of Object.entries(EXPECTED_DRIFT_COUNTS)) {
    if (result[key] !== expected) {
      throw new Error(
        `Drift baseline changed for ${key}: expected ${expected}, received ${result[key]}.`
      );
    }
  }
}

function main(command) {
  if (command === "generate") {
    generateCandidate();
    return;
  }
  if (command === "check") {
    checkCandidateDrift();
    return;
  }

  throw new Error("Usage: node tools/token-pipeline/src/cli.mjs <generate|check>");
}

if (
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href ===
    pathToFileURL(fileURLToPath(import.meta.url)).href
) {
  try {
    main(process.argv[2]);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
