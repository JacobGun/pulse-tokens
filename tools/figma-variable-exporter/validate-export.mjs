import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  normalizeLocalVariablesResponse,
  normalizedCounts
} from "../token-pipeline/src/figma/normalizer.mjs";
import { selectCandidateModes } from "../token-pipeline/src/figma/mode-selector.mjs";
import { validateAliases } from "../token-pipeline/src/figma/alias-validator.mjs";

const pulseConfiguration = {
  collections: [
    { id: "VariableCollectionId:55064:15502", modeIds: ["55064:0", "55064:1"] },
    { id: "VariableCollectionId:55064:15508", modeIds: ["55064:2"] },
    { id: "VariableCollectionId:55064:15586", modeIds: ["55064:3"] },
    {
      id: "VariableCollectionId:60796:13918",
      modeIds: ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"]
    }
  ],
  theme: {
    collectionId: "VariableCollectionId:60796:13918",
    lightModeId: "60796:0",
    darkModeId: "60796:3"
  }
};

export function validateExport(response, configuration = pulseConfiguration) {
  const normalized = normalizeLocalVariablesResponse(response);
  return validateNormalizedExport(normalized, configuration);
}

export function validateNormalizedExport(normalized, configuration = pulseConfiguration) {
  if (
    !configuration ||
    !Array.isArray(configuration.collections) ||
    !configuration.theme
  ) {
    throw new Error("An explicit collection and theme mode configuration is required.");
  }
  const configured = new Map();
  for (const entry of configuration.collections) {
    if (
      !entry ||
      typeof entry.id !== "string" ||
      !entry.id ||
      !Array.isArray(entry.modeIds) ||
      entry.modeIds.length === 0 ||
      entry.modeIds.some((id) => typeof id !== "string" || !id) ||
      new Set(entry.modeIds).size !== entry.modeIds.length ||
      configured.has(entry.id)
    ) {
      throw new Error("Invalid or duplicate configured collection or mode ID.");
    }
    configured.set(entry.id, new Set(entry.modeIds));
  }

  const collectionsById = new Map(normalized.collections.map((collection) => [collection.id, collection]));
  for (const [collectionId, modeIds] of configured) {
    const collection = collectionsById.get(collectionId);
    if (!collection) {
      throw new Error(`Configured collection ${collectionId} is absent from the export.`);
    }
    const actualModeIds = new Set(collection.modes.map((mode) => mode.id));
    for (const modeId of modeIds) {
      if (!actualModeIds.has(modeId)) {
        throw new Error(`Configured mode ${modeId} is absent from collection ${collectionId}.`);
      }
    }
    for (const modeId of actualModeIds) {
      if (!modeIds.has(modeId)) {
        throw new Error(`Mode ${modeId} in collection ${collectionId} is not configured.`);
      }
    }
  }
  for (const collection of normalized.collections) {
    if (!configured.has(collection.id)) {
      throw new Error(`Collection ${collection.id} is not configured.`);
    }
  }
  const { collectionId, lightModeId, darkModeId } = configuration.theme;
  const themeCollection = collectionsById.get(collectionId);
  if (!themeCollection || !configured.has(collectionId)) {
    throw new Error("The configured theme collection is absent or not configured.");
  }
  const { light, dark } = selectCandidateModes(themeCollection, lightModeId, darkModeId);

  for (const collection of normalized.collections) {
    for (const variable of collection.variables) {
      for (const mode of collection.modes) {
        if (!Object.hasOwn(variable.valuesByMode, mode.id)) {
          throw new Error(`Variable ${variable.id} lacks its value for mode ${mode.id}.`);
        }
      }
    }
  }

  const selections = new Map();
  let modeCombinationsChecked = 0;
  let aliases;
  function validateCombinations(index) {
    if (index === normalized.collections.length) {
      aliases = validateAliases(normalized, selections);
      modeCombinationsChecked += 1;
      return;
    }
    const collection = normalized.collections[index];
    for (const mode of collection.modes) {
      selections.set(collection.id, { light: mode.id, dark: mode.id });
      validateCombinations(index + 1);
    }
    selections.delete(collection.id);
  }
  validateCombinations(0);

  return {
    ...normalizedCounts(normalized),
    ...aliases,
    missingModeValueCount: 0,
    modeCombinationsChecked,
    collections: normalized.collections.map(({ id, name, modes }) => ({
      id,
      name,
      modes
    })),
    themedCollections: [{ collectionId, light, dark }]
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3) {
      throw new Error("Usage: node tools/figma-variable-exporter/validate-export.mjs <export.json>");
    }
    const input = JSON.parse(readFileSync(process.argv[2], "utf8"));
    console.log(JSON.stringify(validateExport(input), null, 2));
  } catch (error) {
    console.error(`Export validation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
