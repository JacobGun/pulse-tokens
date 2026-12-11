import { validateNormalizedExport } from "../../../figma-variable-exporter/validate-export.mjs";
import { checkedColor } from "./color-model.mjs";

function record(value, fields, label) {
  if (
    value === null || typeof value !== "object" || Array.isArray(value) ||
    Object.keys(value).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(value, field))
  ) {
    throw new Error(`Invalid snapshot ${label}.`);
  }
}

function string(value, label) {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Invalid snapshot ${label}.`);
  }
}

function nullableBoolean(value, label) {
  if (value !== null && typeof value !== "boolean") {
    throw new Error(`Invalid snapshot ${label}.`);
  }
}

function finiteValues(value) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    throw new Error("Snapshot contains a non-finite numeric value.");
  }
  if (Array.isArray(value)) {
    value.forEach(finiteValues);
  } else if (value !== null && typeof value === "object") {
    Object.values(value).forEach(finiteValues);
  }
}

export function validateSnapshot(normalized, configuration) {
  record(normalized, ["schemaVersion", "source", "collections"], "root");
  if (normalized.schemaVersion !== 1) throw new Error("Unsupported snapshot schema version.");
  record(normalized.source, ["provider", "id"], "source");
  if (normalized.source.provider !== "figma") throw new Error("Invalid snapshot source provider.");
  string(normalized.source.id, "source ID");
  if (!Array.isArray(normalized.collections)) throw new Error("Invalid snapshot collections.");

  const collectionIds = new Set();
  const variableIds = new Set();
  const variables = [];
  for (const collection of normalized.collections) {
    record(collection, ["id", "key", "name", "defaultModeId", "remote", "hiddenFromPublishing", "modes", "variables"], "collection");
    for (const field of ["id", "key", "name", "defaultModeId"]) string(collection[field], `collection ${field}`);
    if (collectionIds.has(collection.id)) throw new Error("Duplicate snapshot collection ID.");
    collectionIds.add(collection.id);
    nullableBoolean(collection.remote, "collection remote flag");
    nullableBoolean(collection.hiddenFromPublishing, "collection publishing flag");
    if (!Array.isArray(collection.modes) || !Array.isArray(collection.variables)) {
      throw new Error("Invalid snapshot collection modes or variables.");
    }
    const modeIds = new Set();
    for (const mode of collection.modes) {
      record(mode, ["id", "name"], "mode");
      string(mode.id, "mode ID");
      string(mode.name, "mode name");
      if (modeIds.has(mode.id)) throw new Error("Duplicate snapshot mode ID.");
      modeIds.add(mode.id);
    }
    if (!modeIds.has(collection.defaultModeId)) throw new Error("Snapshot default mode is missing.");
    for (const variable of collection.variables) {
      record(variable, ["id", "key", "name", "resolvedType", "description", "scopes", "hiddenFromPublishing", "remote", "valuesByMode"], "variable");
      for (const field of ["id", "key", "name", "resolvedType"]) string(variable[field], `variable ${field}`);
      if (variableIds.has(variable.id)) throw new Error("Duplicate snapshot variable ID.");
      variableIds.add(variable.id);
      variables.push(variable);
      if (variable.description !== null && typeof variable.description !== "string") {
        throw new Error("Invalid snapshot variable description.");
      }
      if (variable.scopes !== null && (!Array.isArray(variable.scopes) || variable.scopes.some((scope) => typeof scope !== "string"))) {
        throw new Error("Invalid snapshot variable scopes.");
      }
      nullableBoolean(variable.hiddenFromPublishing, "variable publishing flag");
      nullableBoolean(variable.remote, "variable remote flag");
      if (variable.valuesByMode === null || typeof variable.valuesByMode !== "object" || Array.isArray(variable.valuesByMode)) {
        throw new Error("Invalid snapshot valuesByMode.");
      }
      for (const [modeId, value] of Object.entries(variable.valuesByMode)) {
        if (!modeIds.has(modeId)) throw new Error("Snapshot variable refers to an unknown mode.");
        if (value?.kind === "alias") {
          record(value, ["kind", "targetVariableId"], "alias");
          string(value.targetVariableId, "alias target");
        } else if (value?.kind === "literal") {
          record(value, ["kind", "value"], "literal");
          finiteValues(value.value);
          if (variable.resolvedType === "COLOR") checkedColor(value.value, [variable.id]);
        } else {
          throw new Error("Invalid snapshot mode value kind.");
        }
      }
    }
  }
  const validation = validateNormalizedExport(normalized, configuration);
  const byId = new Map(variables.map((variable) => [variable.id, variable]));
  for (const variable of variables) {
    for (const value of Object.values(variable.valuesByMode)) {
      if (value.kind === "alias" && byId.get(value.targetVariableId).resolvedType !== variable.resolvedType) {
        throw new Error("Snapshot alias target has an incompatible type.");
      }
    }
  }
  return validation;
}
