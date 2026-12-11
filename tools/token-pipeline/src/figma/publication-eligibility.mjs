import { PULSE_COLOR_COLLECTION_ID } from "./color-model.mjs";
import { prepareSnapshot } from "./snapshot-candidates.mjs";

function validateAllowlist(allowlist, sha256) {
  const fields = ["schemaVersion", "snapshotSha256", "outputVariableIds", "dependencyVariableIds"];
  if (
    !allowlist || typeof allowlist !== "object" || Array.isArray(allowlist) ||
    Object.keys(allowlist).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(allowlist, field)) ||
    allowlist.schemaVersion !== 1
  ) {
    throw new Error("A version 1 publication allowlist is required.");
  }
  if (
    typeof allowlist.snapshotSha256 !== "string" ||
    !/^[a-fA-F0-9]{64}$/.test(allowlist.snapshotSha256) ||
    allowlist.snapshotSha256.toLowerCase() !== sha256
  ) {
    throw new Error("Publication allowlist snapshot SHA-256 mismatch.");
  }
  const ids = new Set();
  for (const field of ["outputVariableIds", "dependencyVariableIds"]) {
    if (!Array.isArray(allowlist[field])) throw new Error("Publication allowlist ID lists are required.");
    for (const id of allowlist[field]) {
      if (typeof id !== "string" || !id) throw new Error("Invalid publication allowlist variable ID.");
      if (ids.has(id)) throw new Error("Duplicate publication allowlist variable ID.");
      ids.add(id);
    }
  }
  return ids;
}

export function prepareEligibleSnapshot(bytes, expectedSha256, configuration, allowlist) {
  const prepared = prepareSnapshot(bytes, expectedSha256, configuration);
  const { sha256, normalized, model } = prepared;
  if (configuration.requiredRoles.length !== 0 || Object.keys(configuration.roleMappings).length !== 0) {
    throw new Error("Semantic role publication is not supported.");
  }
  const allowedIds = validateAllowlist(allowlist, sha256);
  const records = new Map(normalized.collections.flatMap((collection) =>
    collection.variables.map((variable) => [variable.id, { variable, collection }])
  ));
  for (const id of allowedIds) {
    const record = records.get(id);
    if (!record) throw new Error("Publication allowlist contains an unknown variable ID.");
    if (record.variable.resolvedType !== "COLOR") throw new Error("Publication allowlist variables must be colors.");
    if (record.variable.hiddenFromPublishing !== false || record.collection.hiddenFromPublishing !== false) {
      throw new Error("Publication status must be explicitly false for allowlisted variables and their collections.");
    }
  }
  for (const id of allowlist.outputVariableIds) {
    if (records.get(id).collection.id !== PULSE_COLOR_COLLECTION_ID) {
      throw new Error("Output variables must belong to the Pulse color collection.");
    }
  }
  if (model.themes.length !== 6 || new Set(model.themes.map(({ modeId }) => modeId)).size !== 6) {
    throw new Error("All six color themes are required for publication eligibility.");
  }
  for (const theme of model.themes) {
    const colors = new Map(theme.colors.map((color) => [color.variableId, color]));
    for (const id of allowlist.outputVariableIds) {
      const color = colors.get(id);
      if (!color || color.aliasChain[0] !== id) {
        throw new Error("Output variable is missing from a color theme.");
      }
      for (const dependencyId of color.aliasChain) {
        if (!allowedIds.has(dependencyId)) throw new Error("Alias dependency is missing from the publication allowlist.");
        const record = records.get(dependencyId);
        if (!record || record.variable.hiddenFromPublishing !== false || record.collection.hiddenFromPublishing !== false) {
          throw new Error("Alias dependency publication status must be explicitly false.");
        }
      }
    }
  }
  const eligibility = {
    schemaVersion: 1,
    assessment: "eligibility-only",
    snapshotSha256: sha256,
    eligibleVariableIds: [...allowlist.outputVariableIds].sort(),
    themeIds: model.themes.map(({ id }) => id)
  };
  return { ...prepared, eligibility };
}

export function assessPublicationEligibility(bytes, expectedSha256, configuration, allowlist) {
  return prepareEligibleSnapshot(bytes, expectedSha256, configuration, allowlist).eligibility;
}
