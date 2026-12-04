import { toKebabCase } from "../core/token-core.mjs";

function compareText(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function requiredString(record, field) {
  const value = record[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid Figma Variables field: ${field}.`);
  }
  return value;
}

function optionalBoolean(record, field) {
  if (!Object.hasOwn(record, field)) return null;
  if (typeof record[field] !== "boolean") {
    throw new Error(`Invalid Figma Variables field: ${field}.`);
  }
  return record[field];
}

function optionalDescription(record) {
  if (!Object.hasOwn(record, "description")) return null;
  if (record.description !== null && typeof record.description !== "string") {
    throw new Error("Invalid Figma Variables field: description.");
  }
  return record.description;
}

function optionalScopes(record) {
  if (!Object.hasOwn(record, "scopes")) return null;
  if (record.scopes === null) return null;
  if (
    !Array.isArray(record.scopes) ||
    record.scopes.some((scope) => typeof scope !== "string")
  ) {
    throw new Error("Invalid Figma Variables field: scopes.");
  }
  return [...record.scopes].sort(compareText);
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!isRecord(value)) return value;

  return Object.fromEntries(
    Object.keys(value)
      .sort(compareText)
      .map((key) => [key, stableValue(value[key])])
  );
}

function normalizeModeValue(value) {
  if (isRecord(value) && value.type === "VARIABLE_ALIAS") {
    if (typeof value.id !== "string" || value.id.length === 0) {
      throw new Error("Malformed Figma variable alias.");
    }
    return {
      kind: "alias",
      targetVariableId: value.id
    };
  }

  return {
    kind: "literal",
    value: stableValue(value)
  };
}

function normalizeCollection(collectionId, rawCollection) {
  if (!isRecord(rawCollection)) {
    throw new Error("Invalid Figma variable collection.");
  }

  const id = requiredString(rawCollection, "id");
  if (id !== collectionId) {
    throw new Error("Figma collection ID does not match its response key.");
  }

  if (!Array.isArray(rawCollection.modes)) {
    throw new Error("Invalid Figma collection modes.");
  }

  const modes = rawCollection.modes.map((mode) => {
    if (!isRecord(mode)) throw new Error("Invalid Figma collection mode.");
    return {
      id: requiredString(mode, "modeId"),
      name: requiredString(mode, "name")
    };
  });
  const modeIds = new Set();
  for (const mode of modes) {
    if (modeIds.has(mode.id)) {
      throw new Error("Duplicate Figma mode ID in a collection.");
    }
    modeIds.add(mode.id);
  }
  modes.sort((left, right) =>
    compareText(left.id, right.id) || compareText(left.name, right.name)
  );

  const defaultModeId = requiredString(rawCollection, "defaultModeId");
  if (!modeIds.has(defaultModeId)) {
    throw new Error("Figma collection default mode is not present.");
  }

  return {
    id,
    key: requiredString(rawCollection, "key"),
    name: requiredString(rawCollection, "name"),
    defaultModeId,
    remote: optionalBoolean(rawCollection, "remote"),
    hiddenFromPublishing: optionalBoolean(
      rawCollection,
      "hiddenFromPublishing"
    ),
    modes,
    variables: []
  };
}

function normalizeVariable(variableId, rawVariable, collectionsById) {
  if (!isRecord(rawVariable)) {
    throw new Error("Invalid Figma variable.");
  }

  const id = requiredString(rawVariable, "id");
  if (id !== variableId) {
    throw new Error("Figma variable ID does not match its response key.");
  }

  const collectionId = requiredString(rawVariable, "variableCollectionId");
  const collection = collectionsById.get(collectionId);
  if (!collection) {
    throw new Error("Figma variable refers to an unknown collection.");
  }

  const rawValuesByMode = rawVariable.valuesByMode;
  if (!isRecord(rawValuesByMode)) {
    throw new Error("Invalid Figma variable valuesByMode.");
  }

  const knownModeIds = new Set(collection.modes.map((mode) => mode.id));
  const valuesByMode = {};
  for (const modeId of Object.keys(rawValuesByMode).sort(compareText)) {
    if (!knownModeIds.has(modeId)) {
      throw new Error("Figma variable refers to an unknown mode.");
    }
    valuesByMode[modeId] = normalizeModeValue(rawValuesByMode[modeId]);
  }

  return {
    id,
    key: requiredString(rawVariable, "key"),
    name: requiredString(rawVariable, "name"),
    resolvedType: requiredString(rawVariable, "resolvedType"),
    description: optionalDescription(rawVariable),
    scopes: optionalScopes(rawVariable),
    hiddenFromPublishing: optionalBoolean(
      rawVariable,
      "hiddenFromPublishing"
    ),
    remote: optionalBoolean(rawVariable, "remote"),
    valuesByMode
  };
}

export function normalizeLocalVariablesResponse(
  response,
  { sourceId = "pulse-foundations" } = {}
) {
  if (
    !isRecord(response) ||
    response.status !== 200 ||
    response.error !== false ||
    !isRecord(response.meta) ||
    !isRecord(response.meta.variableCollections) ||
    !isRecord(response.meta.variables)
  ) {
    throw new Error("Invalid local Figma Variables response.");
  }
  if (typeof sourceId !== "string" || sourceId.length === 0) {
    throw new Error("Invalid stable Figma source identifier.");
  }

  const collectionsById = new Map();
  for (const [collectionId, rawCollection] of Object.entries(
    response.meta.variableCollections
  )) {
    const collection = normalizeCollection(collectionId, rawCollection);
    if (collectionsById.has(collection.id)) {
      throw new Error("Duplicate Figma collection ID.");
    }
    collectionsById.set(collection.id, collection);
  }

  const seenVariableIds = new Set();
  for (const [variableId, rawVariable] of Object.entries(
    response.meta.variables
  )) {
    const variable = normalizeVariable(
      variableId,
      rawVariable,
      collectionsById
    );
    if (seenVariableIds.has(variable.id)) {
      throw new Error("Duplicate Figma variable ID.");
    }
    seenVariableIds.add(variable.id);
    collectionsById.get(rawVariable.variableCollectionId).variables.push(variable);
  }

  const collections = [...collectionsById.values()]
    .map((collection) => ({
      ...collection,
      variables: collection.variables.sort(
        (left, right) =>
          compareText(left.id, right.id) || compareText(left.name, right.name)
      )
    }))
    .sort(
      (left, right) =>
        compareText(left.id, right.id) || compareText(left.name, right.name)
    );

  return {
    schemaVersion: 1,
    source: {
      provider: "figma",
      id: sourceId
    },
    collections
  };
}

export function serializeNormalizedVariables(normalized) {
  return `${JSON.stringify(normalized, null, 2)}\n`;
}

function variableRecords(normalized) {
  return normalized.collections.flatMap((collection) =>
    collection.variables.map((variable) => ({ collection, variable }))
  );
}

export function analyzeVariableNames(normalized) {
  const duplicateSourceNames = [];
  for (const collection of normalized.collections) {
    const byName = new Map();
    for (const variable of collection.variables) {
      const group = byName.get(variable.name) ?? [];
      group.push(variable.id);
      byName.set(variable.name, group);
    }
    for (const [name, ids] of byName) {
      if (ids.length > 1) {
        duplicateSourceNames.push({
          collectionId: collection.id,
          name,
          variableIds: ids.sort(compareText)
        });
      }
    }
  }

  const byEmittedName = new Map();
  for (const { collection, variable } of variableRecords(normalized)) {
    const emittedName = `--${toKebabCase(variable.name)}`;
    const group = byEmittedName.get(emittedName) ?? [];
    group.push({
      collectionId: collection.id,
      variableId: variable.id,
      sourceName: variable.name
    });
    byEmittedName.set(emittedName, group);
  }

  const normalizedNameCollisions = [];
  for (const [emittedName, variables] of byEmittedName) {
    if (variables.length > 1) {
      normalizedNameCollisions.push({
        emittedName,
        variables: variables.sort(
          (left, right) =>
            compareText(left.collectionId, right.collectionId) ||
            compareText(left.variableId, right.variableId)
        )
      });
    }
  }

  duplicateSourceNames.sort(
    (left, right) =>
      compareText(left.collectionId, right.collectionId) ||
      compareText(left.name, right.name)
  );
  normalizedNameCollisions.sort((left, right) =>
    compareText(left.emittedName, right.emittedName)
  );

  return { duplicateSourceNames, normalizedNameCollisions };
}

export function unsupportedCandidateTypes(normalized) {
  return variableRecords(normalized)
    .filter(({ variable }) => variable.resolvedType !== "COLOR")
    .map(({ collection, variable }) => ({
      collectionId: collection.id,
      variableId: variable.id,
      resolvedType: variable.resolvedType
    }))
    .sort(
      (left, right) =>
        compareText(left.collectionId, right.collectionId) ||
        compareText(left.variableId, right.variableId)
    );
}

export function normalizedCounts(normalized) {
  return {
    collectionCount: normalized.collections.length,
    variableCount: normalized.collections.reduce(
      (count, collection) => count + collection.variables.length,
      0
    ),
    hiddenCollectionCount: normalized.collections.filter(
      (collection) => collection.hiddenFromPublishing === true
    ).length,
    hiddenVariableCount: variableRecords(normalized).filter(
      ({ variable }) => variable.hiddenFromPublishing === true
    ).length
  };
}
