import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { validateArtifactsRoot } from "../core/artifact-path.mjs";
import { writeFile } from "../core/file-utils.mjs";
import {
  analyzeVariableNames,
  normalizeLocalVariablesResponse,
  normalizedCounts,
  serializeNormalizedVariables,
  unsupportedCandidateTypes
} from "./normalizer.mjs";
import { validateAliases } from "./alias-validator.mjs";
import { selectCandidateModes } from "./mode-selector.mjs";

const PIPELINE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../.."
);
const INPUT_FILE = path.join(
  PIPELINE_ROOT,
  "test",
  "fixtures",
  "figma",
  "local-variables.minimal.json"
);
const OUTPUT_DIRECTORY = path.join(PIPELINE_ROOT, ".generated", "figma");
const OUTPUT_FILE = path.join(
  OUTPUT_DIRECTORY,
  "figma-variables.normalized.json"
);
const SOURCE_ID = "pulse-foundations";
const FIXTURE_MODE_IDS = {
  light: "mode-light",
  dark: "mode-dark"
};

function readOfflineFixture() {
  if (!fs.existsSync(INPUT_FILE)) {
    throw new Error("Offline Figma Variables fixture is missing.");
  }
  try {
    return JSON.parse(fs.readFileSync(INPUT_FILE, "utf8"));
  } catch {
    throw new Error("Offline Figma Variables fixture is not valid JSON.");
  }
}

function normalizeFixture() {
  return normalizeLocalVariablesResponse(readOfflineFixture(), {
    sourceId: SOURCE_ID
  });
}

function validateFixture(normalized) {
  const selectionsByCollection = new Map();
  const selectedModes = [];

  for (const collection of normalized.collections) {
    const selection = selectCandidateModes(
      collection,
      FIXTURE_MODE_IDS.light,
      FIXTURE_MODE_IDS.dark
    );
    selectionsByCollection.set(collection.id, {
      light: selection.light.id,
      dark: selection.dark.id
    });
    selectedModes.push({ collectionId: collection.id, ...selection });
  }

  const nameAnalysis = analyzeVariableNames(normalized);
  if (
    nameAnalysis.duplicateSourceNames.length > 0 ||
    nameAnalysis.normalizedNameCollisions.length > 0
  ) {
    throw new Error("Duplicate source or normalized variable names were detected.");
  }

  const aliases = validateAliases(normalized, selectionsByCollection);
  return { selectedModes, aliases, nameAnalysis };
}

export function resolveOfflineOutputPath() {
  const outputDirectory = validateArtifactsRoot(
    PIPELINE_ROOT,
    OUTPUT_DIRECTORY
  );
  const outputFile = path.resolve(outputDirectory, path.basename(OUTPUT_FILE));
  const relativeFile = path.relative(outputDirectory, outputFile);

  if (
    relativeFile === "" ||
    relativeFile.startsWith("..") ||
    path.isAbsolute(relativeFile)
  ) {
    throw new Error("Normalized candidate output is outside its validated directory.");
  }

  if (fs.existsSync(outputFile)) {
    const stats = fs.lstatSync(outputFile);
    if (stats.isSymbolicLink() || !stats.isFile()) {
      throw new Error("Normalized candidate output must be a regular file.");
    }
  }

  return outputFile;
}

export function checkOfflineFixture() {
  const normalized = normalizeFixture();
  const repeated = normalizeFixture();
  const serialized = serializeNormalizedVariables(normalized);
  const repeatedSerialized = serializeNormalizedVariables(repeated);
  if (serialized !== repeatedSerialized) {
    throw new Error("Offline normalization is not deterministic.");
  }

  const validation = validateFixture(normalized);
  const counts = normalizedCounts(normalized);
  const unsupportedTypes = unsupportedCandidateTypes(normalized);
  return {
    deterministic: true,
    ...counts,
    modes: validation.selectedModes,
    ...validation.aliases,
    unsupportedCandidateTypeCount: unsupportedTypes.length,
    unsupportedCandidateTypes: unsupportedTypes,
    ...validation.nameAnalysis
  };
}

export function normalizeOfflineFixture() {
  const normalized = normalizeFixture();
  const validation = validateFixture(normalized);
  const outputFile = resolveOfflineOutputPath();
  writeFile(outputFile, serializeNormalizedVariables(normalized));

  const counts = normalizedCounts(normalized);
  const modeNames = validation.selectedModes
    .map(
      ({ collectionId, light, dark }) =>
        `${collectionId}: ${light.name} / ${dark.name}`
    )
    .join("; ");
  process.stdout.write(
    "Synthetic/offline candidate data; not production authority.\n" +
      `Collections: ${counts.collectionCount}\n` +
      `Variables: ${counts.variableCount}\n` +
      `Modes: ${modeNames}\n` +
      `Output: ${outputFile}\n`
  );
}

function printOfflineCheck() {
  const report = checkOfflineFixture();
  process.stdout.write(
    "Synthetic/offline validation only; no Figma API request or file writes.\n" +
      `${JSON.stringify(report, null, 2)}\n`
  );
}

function main(command) {
  if (command === "normalize") {
    normalizeOfflineFixture();
    return;
  }
  if (command === "check") {
    printOfflineCheck();
    return;
  }
  throw new Error("Usage: node tools/token-pipeline/src/figma/cli.mjs <normalize|check>");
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
