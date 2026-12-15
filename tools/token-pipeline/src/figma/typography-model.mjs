import { toKebabCase } from "../core/token-core.mjs";

export function createTypographyResolver(normalized) {
  const records = new Map(
    normalized.collections.flatMap((collection) =>
      collection.variables.map((variable) => [
        variable.id,
        { collection, variable }
      ])
    )
  );

  return function resolveTypographyValue(
    sourceId,
    sourceModeId,
    collectionModeIds = new Map()
  ) {
    const chain = [];
    const visited = new Set();
    const selections = new Map(collectionModeIds);
    const source = records.get(sourceId);

    if (!source) {
      throw new Error(`Missing source variable ${sourceId}.`);
    }

    if (
      selections.has(source.collection.id) &&
      selections.get(source.collection.id) !== sourceModeId
    ) {
      throw new Error("Conflicting source collection mode.");
    }

    selections.set(source.collection.id, sourceModeId);

    const expectedType = source.variable.resolvedType;

    if (!["STRING", "FLOAT"].includes(expectedType)) {
      throw new Error(`Unsupported typography type ${expectedType}.`);
    }

    let id = sourceId;

    while (true) {
      if (visited.has(id)) {
        throw new Error(`Circular typography alias: ${[...chain, id].join(" -> ")}`);
      }

      visited.add(id);
      chain.push(id);

      const record = records.get(id);

      if (!record) {
        throw new Error(`Missing typography alias target ${id}.`);
      }

      if (record.variable.resolvedType !== expectedType) {
        throw new Error(`Incompatible typography alias type for ${id}.`);
      }

      const modeId = selections.get(record.collection.id);

      if (!modeId) {
        throw new Error(
          `Explicit mode mapping required for collection ${record.collection.id}.`
        );
      }

      if (!record.collection.modes.some((mode) => mode.id === modeId)) {
        throw new Error(`Invalid typography mode ${modeId}.`);
      }

      const modeValue = record.variable.valuesByMode[modeId];

      if (!modeValue) {
        throw new Error(`Missing typography value for ${id}.`);
      }

      if (modeValue.kind === "alias") {
        id = modeValue.targetVariableId;
        continue;
      }

      if (modeValue.kind !== "literal") {
        throw new Error(`Invalid typography value for ${id}.`);
      }

      const value = modeValue.value;

      if (expectedType === "STRING") {
        if (typeof value !== "string" || !value.trim()) {
          throw new Error(`Invalid STRING typography value for ${id}.`);
        }
      } else if (
        typeof value !== "number" ||
        !Number.isFinite(value)
      ) {
        throw new Error(`Invalid FLOAT typography value for ${id}.`);
      }

      return {
        value,
        type: expectedType,
        chain
      };
    }
  };
}

const TYPESCALE_COLLECTION_ID = "VariableCollectionId:55064:15508";
const TYPESCALE_MODE_ID = "55064:2";
const FONT_THEME_COLLECTION_ID = "VariableCollectionId:55064:15502";
const FONT_THEME_MODE_ID = "55064:0";

const TYPOGRAPHY_PROPERTIES = new Map([
  ["Font", { key: "font", type: "STRING", required: true }],
  ["Weight", { key: "weight", type: "STRING", required: true }],
  ["Size", { key: "size", type: "FLOAT", required: true }],
  ["Tracking", { key: "tracking", type: "FLOAT", required: true }],
  ["Line Height", { key: "lineHeight", type: "FLOAT", required: true }],
  ["Weight-emphasized", { key: "weightEmphasized", type: "STRING", required: false }]
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function buildPulseTypographyModel(normalized) {
  const collection = normalized.collections.find(({ id }) => id === TYPESCALE_COLLECTION_ID);
  if (!collection) {
    throw new Error(`Typography collection ${TYPESCALE_COLLECTION_ID} is missing.`);
  }
  if (!collection.modes.some(({ id }) => id === TYPESCALE_MODE_ID)) {
    throw new Error(`Typography mode ${TYPESCALE_MODE_ID} is missing.`);
  }

  const selections = new Map([
    [TYPESCALE_COLLECTION_ID, TYPESCALE_MODE_ID],
    [FONT_THEME_COLLECTION_ID, FONT_THEME_MODE_ID]
  ]);
  const records = new Map(normalized.collections.flatMap((entry) =>
    entry.variables.map((variable) => [variable.id, { collection: entry, variable }])
  ));
  const resolver = createTypographyResolver(normalized);
  const grouped = new Map();

  for (const variable of collection.variables) {
    const segments = variable.name.split("/");
    const propertyName = segments.pop();
    const roleName = segments.join("/");
    const property = TYPOGRAPHY_PROPERTIES.get(propertyName);
    if (!roleName || segments.some((segment) => !segment.trim()) || !property) {
      throw new Error(`Invalid typography variable name ${variable.name}.`);
    }
    if (variable.resolvedType !== property.type) {
      throw new Error(`Invalid typography type for ${variable.name}; expected ${property.type}.`);
    }
    const properties = grouped.get(roleName) ?? new Map();
    if (properties.has(propertyName)) {
      throw new Error(`Duplicate typography property ${propertyName} for ${roleName}.`);
    }
    properties.set(propertyName, variable);
    grouped.set(roleName, properties);
  }

  if (grouped.size === 0) {
    throw new Error("Typography collection has no roles.");
  }

  const groupedRoles = [];
  const sourceNamesById = new Map();
  for (const [name, variables] of [...grouped].sort(([left], [right]) => compareText(left, right))) {
    const id = toKebabCase(name.startsWith("Static/") ? name.slice("Static/".length) : name);
    if (!id) {
      throw new Error(`Invalid semantic typography role identifier for ${name}.`);
    }
    if (sourceNamesById.has(id)) {
      throw new Error(`Duplicate semantic typography role identifier ${id} for ${sourceNamesById.get(id)} and ${name}.`);
    }
    sourceNamesById.set(id, name);
    groupedRoles.push({ name, variables, id });
  }

  const roles = groupedRoles.map(({ name, variables, id }) => {
    const properties = {};
    for (const [propertyName, property] of TYPOGRAPHY_PROPERTIES) {
      const variable = variables.get(propertyName);
      if (!variable) {
        if (property.required) {
          throw new Error(`Missing typography property ${propertyName} for ${name}.`);
        }
        continue;
      }
      const { value, type, chain } = resolver(variable.id, TYPESCALE_MODE_ID, selections);
      properties[property.key] = {
        variableId: variable.id,
        name: variable.name,
        resolvedType: type,
        value,
        aliasChain: chain,
        provenance: chain.map((id) => {
          const record = records.get(id);
          return {
            variableId: id,
            collectionId: record.collection.id,
            name: record.variable.name,
            resolvedType: record.variable.resolvedType,
            modeId: selections.get(record.collection.id)
          };
        })
      };
    }
    return { name, id, properties };
  });

  return {
    schemaVersion: 1,
    source: { ...normalized.source },
    collectionId: TYPESCALE_COLLECTION_ID,
    modeId: TYPESCALE_MODE_ID,
    collectionModeSelections: Object.fromEntries(selections),
    roles
  };
}