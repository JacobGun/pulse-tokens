import { toKebabCase } from "../core/token-core.mjs";
import { analyzeVariableNames } from "./normalizer.mjs";

export const PULSE_COLOR_COLLECTION_ID = "VariableCollectionId:60796:13918";

const THEME_MODES = Object.freeze([
  { modeId: "60796:0", id: "pulse-light-default", mode: "light", contrast: "default" },
  { modeId: "60796:1", id: "pulse-light-high", mode: "light", contrast: "high" },
  { modeId: "60796:2", id: "pulse-light-medium", mode: "light", contrast: "medium" },
  { modeId: "60796:3", id: "pulse-dark-default", mode: "dark", contrast: "default" },
  { modeId: "60796:4", id: "pulse-dark-high", mode: "dark", contrast: "high" },
  { modeId: "60796:5", id: "pulse-dark-medium", mode: "dark", contrast: "medium" }
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function checkedColor(value, chain) {
  if (!isRecord(value)) {
    throw new Error(`Invalid COLOR value for alias chain ${chain.join(" -> ")}.`);
  }
  const alpha = Object.hasOwn(value, "a") ? value.a : 1;
  for (const [channel, number] of Object.entries({ r: value.r, g: value.g, b: value.b, a: alpha })) {
    if (typeof number !== "number" || !Number.isFinite(number) || number < 0 || number > 1) {
      throw new Error(`Invalid COLOR channel ${channel} for alias chain ${chain.join(" -> ")}.`);
    }
  }
  return { r: value.r, g: value.g, b: value.b, a: alpha };
}

export function createColorResolver(normalized) {
  const records = new Map(
    normalized.collections.flatMap((collection) =>
      collection.variables.map((variable) => [variable.id, { collection, variable }])
    )
  );
  return function resolveColor(sourceId, sourceModeId, collectionModeIds = new Map()) {
    const chain = [];
    const visited = new Set();
    const source = records.get(sourceId);
    if (!source) throw new Error(`Missing source variable ${sourceId}; alias chain: ${sourceId}.`);
    const selections = new Map(collectionModeIds);
    if (selections.has(source.collection.id) && selections.get(source.collection.id) !== sourceModeId) {
      throw new Error(`Conflicting mode mapping for source collection ${source.collection.id}.`);
    }
    selections.set(source.collection.id, sourceModeId);
    let id = sourceId;
    while (true) {
      chain.push(id);
      if (visited.has(id)) {
        throw new Error(`Circular color alias; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      visited.add(id);
      const record = records.get(id);
      if (!record) {
        throw new Error(`Missing color alias target ${id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (record.variable.resolvedType !== "COLOR") {
        throw new Error(`Incompatible variable type ${record.variable.resolvedType}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      const modeId = selections.get(record.collection.id);
      if (typeof modeId !== "string" || !modeId) {
        throw new Error(`Explicit mode mapping required for collection ${record.collection.id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (!record.collection.modes.some((mode) => mode.id === modeId)) {
        throw new Error(`Mode ${modeId} is absent from collection ${record.collection.id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      const modeValue = record.variable.valuesByMode[modeId];
      if (!modeValue) {
        throw new Error(`Missing mode value ${modeId} for variable ${id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (modeValue.kind === "alias") {
        id = modeValue.targetVariableId;
      } else if (modeValue.kind === "literal") {
        return { color: checkedColor(modeValue.value, chain), chain };
      } else {
        throw new Error(`Invalid mode value for variable ${id}; alias chain: ${chain.join(" -> ")}.`);
      }
    }
  };
}

export function buildPulseColorModel(normalized, {
  modeMappingsByPulseMode = {},
  requiredRoles,
  roleMappings
} = {}) {
  const collection = normalized.collections.find(({ id }) => id === PULSE_COLOR_COLLECTION_ID);
  if (!collection) throw new Error(`Color collection ${PULSE_COLOR_COLLECTION_ID} is missing.`);
  if (!isRecord(modeMappingsByPulseMode)) {
    throw new Error("Color mode mappings must be an object keyed by Pulse mode ID.");
  }
  for (const [modeId, mappings] of Object.entries(modeMappingsByPulseMode)) {
    if (!THEME_MODES.some((mode) => mode.modeId === modeId) || !isRecord(mappings)) {
      throw new Error(`Invalid collection mode mappings for Pulse mode ${modeId}.`);
    }
    for (const [collectionId, targetModeId] of Object.entries(mappings)) {
      const target = normalized.collections.find(({ id }) => id === collectionId);
      if (!target || typeof targetModeId !== "string" || !target.modes.some(({ id }) => id === targetModeId)) {
        throw new Error(`Invalid mode mapping for collection ${collectionId} in Pulse mode ${modeId}.`);
      }
      if (collectionId === collection.id && targetModeId !== modeId) {
        throw new Error(`Conflicting mode mapping for source collection ${collection.id}.`);
      }
    }
  }

  const analysis = analyzeVariableNames(normalized);
  if (
    analysis.duplicateSourceNames.some((entry) => entry.collectionId === collection.id) ||
    analysis.normalizedNameCollisions.some((entry) =>
      entry.variables.filter((variable) => variable.collectionId === collection.id).length > 1
    )
  ) {
    throw new Error("Duplicate normalized CSS token names in the color collection.");
  }
  for (const variable of collection.variables) {
    if (!toKebabCase(variable.name)) throw new Error(`Variable ${variable.id} has an invalid CSS name.`);
  }

  if (
    !Array.isArray(requiredRoles) ||
    requiredRoles.some((role) => typeof role !== "string" || !role) ||
    new Set(requiredRoles).size !== requiredRoles.length ||
    !isRecord(roleMappings)
  ) {
    throw new Error("Explicit, unique required roles and role mappings are required.");
  }
  const required = new Set(requiredRoles);
  for (const role of Object.keys(roleMappings)) {
    if (!required.has(role)) throw new Error(`Unexpected semantic role mapping ${role}.`);
  }
  const roles = Object.fromEntries([...requiredRoles].sort(compareText).map((role) => {
    const variableId = Object.hasOwn(roleMappings, role) ? roleMappings[role] : undefined;
    if (typeof variableId !== "string" || !variableId) {
      throw new Error(`Missing or ambiguous semantic role mapping for ${role}.`);
    }
    if (!collection.variables.some((variable) => variable.id === variableId)) {
      throw new Error(`Semantic role ${role} refers to missing color variable ${variableId}.`);
    }
    return [role, variableId];
  }));

  const records = new Map(normalized.collections.flatMap((entry) =>
    entry.variables.map((variable) => [variable.id, { collection: entry, variable }])
  ));
  const resolver = createColorResolver(normalized);
  const themes = THEME_MODES.map(({ modeId, ...theme }) => {
    if (!collection.modes.some(({ id }) => id === modeId)) {
      throw new Error(`Configured color mode ${modeId} is missing.`);
    }
    const selections = new Map(Object.entries(modeMappingsByPulseMode[modeId] ?? {}));
    selections.set(collection.id, modeId);
    const collectionModeSelections = Object.fromEntries([...selections].sort(([a], [b]) => compareText(a, b)));
    const colors = collection.variables.map((variable) => {
      const { color, chain } = resolver(variable.id, modeId, selections);
      const provenance = chain.map((id) => {
        const record = records.get(id);
        return {
          variableId: id,
          collectionId: record.collection.id,
          name: record.variable.name,
          resolvedType: record.variable.resolvedType,
          modeId: selections.get(record.collection.id)
        };
      });
      return {
        variableId: variable.id,
        collectionId: collection.id,
        name: variable.name,
        resolvedType: variable.resolvedType,
        color,
        aliasChain: chain,
        provenance
      };
    });
    return { ...theme, modeId, collectionModeSelections, colors, roles: { ...roles } };
  });
  return { schemaVersion: 1, source: { ...normalized.source }, themes };
}
