import { toKebabCase } from "../core/token-core.mjs";

export const PULSE_SHAPE_COLLECTION_ID = "VariableCollectionId:55064:15586";
export const PULSE_SHAPE_MODE_ID = "55064:3";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function createShapeResolver(normalized) {
  const records = new Map(
    normalized.collections.flatMap((collection) =>
      collection.variables.map((variable) => [variable.id, { collection, variable }])
    )
  );

  return function resolveShapeValue(sourceId, sourceModeId, collectionModeIds = new Map()) {
    const source = records.get(sourceId);
    if (!source) throw new Error(`Missing source variable ${sourceId}.`);
    const selections = new Map(collectionModeIds);
    if (selections.has(source.collection.id) && selections.get(source.collection.id) !== sourceModeId) {
      throw new Error(`Conflicting mode mapping for source collection ${source.collection.id}.`);
    }
    selections.set(source.collection.id, sourceModeId);

    const chain = [];
    const visited = new Set();
    let id = sourceId;
    while (true) {
      chain.push(id);
      if (visited.has(id)) {
        throw new Error(`Circular shape alias: ${chain.join(" -> ")}.`);
      }
      visited.add(id);
      const record = records.get(id);
      if (!record) {
        throw new Error(`Missing shape alias target ${id}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (record.variable.resolvedType !== "FLOAT") {
        throw new Error(`Incompatible shape type for ${id}; alias chain: ${chain.join(" -> ")}.`);
      }
      const modeId = selections.get(record.collection.id);
      if (typeof modeId !== "string" || !modeId) {
        throw new Error(`Explicit mode mapping required for collection ${record.collection.id}.`);
      }
      if (!record.collection.modes.some((mode) => mode.id === modeId)) {
        throw new Error(`Invalid shape mode ${modeId} for collection ${record.collection.id}.`);
      }
      const modeValue = record.variable.valuesByMode[modeId];
      if (!modeValue) throw new Error(`Missing shape value for ${id} in mode ${modeId}.`);
      if (modeValue.kind === "alias") {
        id = modeValue.targetVariableId;
        continue;
      }
      if (modeValue.kind !== "literal") {
        throw new Error(`Invalid shape value for ${id}.`);
      }
      const value = modeValue.value;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        throw new Error(`Invalid FLOAT shape value for ${id}.`);
      }
      return { value, type: "FLOAT", chain };
    }
  };
}

export function buildPulseShapeModel(normalized, { modeMappings = {} } = {}) {
  const collection = normalized.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID);
  if (!collection) throw new Error(`Shape collection ${PULSE_SHAPE_COLLECTION_ID} is missing.`);
  if (!collection.modes.some(({ id }) => id === PULSE_SHAPE_MODE_ID)) {
    throw new Error(`Shape mode ${PULSE_SHAPE_MODE_ID} is missing.`);
  }
  if (modeMappings === null || typeof modeMappings !== "object" || Array.isArray(modeMappings)) {
    throw new Error("Shape mode mappings must be an object keyed by collection ID.");
  }

  const selections = new Map(Object.entries(modeMappings));
  if (selections.has(collection.id) && selections.get(collection.id) !== PULSE_SHAPE_MODE_ID) {
    throw new Error(`Conflicting mode mapping for source collection ${collection.id}.`);
  }
  selections.set(collection.id, PULSE_SHAPE_MODE_ID);
  for (const [collectionId, modeId] of selections) {
    const target = normalized.collections.find(({ id }) => id === collectionId);
    if (!target || typeof modeId !== "string" || !target.modes.some(({ id }) => id === modeId)) {
      throw new Error(`Invalid shape mode mapping for collection ${collectionId}.`);
    }
  }

  if (collection.variables.length === 0) throw new Error("Shape collection has no corners.");
  const records = new Map(normalized.collections.flatMap((entry) =>
    entry.variables.map((variable) => [variable.id, { collection: entry, variable }])
  ));
  const resolve = createShapeResolver(normalized);
  const namesById = new Map();
  const corners = [...collection.variables]
    .sort((left, right) => compareText(left.name, right.name) || compareText(left.id, right.id))
    .map((variable) => {
      const segments = variable.name.split("/");
      if (segments.length !== 2 || segments[0] !== "Corner" || !segments[1].trim()) {
        throw new Error(`Invalid shape variable name ${variable.name}.`);
      }
      const id = toKebabCase(segments[1]);
      if (!id) throw new Error(`Invalid semantic shape identifier for ${variable.name}.`);
      if (namesById.has(id)) {
        throw new Error(`Duplicate semantic shape identifier ${id} for ${namesById.get(id)} and ${variable.name}.`);
      }
      namesById.set(id, variable.name);
      return { id, variable };
    })
    .map(({ id, variable }) => {
      const { value, type, chain } = resolve(variable.id, PULSE_SHAPE_MODE_ID, selections);
      return {
        id,
        variableId: variable.id,
        name: variable.name,
        resolvedType: type,
        value,
        aliasChain: chain,
        provenance: chain.map((chainId) => {
          const record = records.get(chainId);
          return {
            variableId: chainId,
            collectionId: record.collection.id,
            name: record.variable.name,
            resolvedType: record.variable.resolvedType,
            modeId: selections.get(record.collection.id)
          };
        })
      };
    });

  return {
    schemaVersion: 1,
    source: { ...normalized.source },
    collectionId: PULSE_SHAPE_COLLECTION_ID,
    modeId: PULSE_SHAPE_MODE_ID,
    collectionModeSelections: Object.fromEntries([...selections].sort(([left], [right]) => compareText(left, right))),
    corners
  };
}
