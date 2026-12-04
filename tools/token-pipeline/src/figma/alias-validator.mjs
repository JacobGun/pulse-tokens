function compareText(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function variableRecords(normalized) {
  return normalized.collections.flatMap((collection) =>
    collection.variables.map((variable) => ({ collection, variable }))
  );
}

function findCycles(graph) {
  const state = new Map();
  const stack = [];
  const cycles = new Map();

  function visit(variableId) {
    state.set(variableId, 1);
    stack.push(variableId);

    for (const targetId of graph.get(variableId) ?? []) {
      if (state.get(targetId) === 1) {
        const cycle = stack.slice(stack.indexOf(targetId)).sort(compareText);
        cycles.set(cycle.join("\u0000"), cycle);
      } else if (!state.has(targetId)) {
        visit(targetId);
      }
    }

    stack.pop();
    state.set(variableId, 2);
  }

  for (const variableId of [...graph.keys()].sort(compareText)) {
    if (!state.has(variableId)) visit(variableId);
  }
  return [...cycles.values()].sort((left, right) =>
    compareText(left.join("\u0000"), right.join("\u0000"))
  );
}

function assertNoCycles(graph, modeLabel) {
  const cycles = findCycles(graph);
  if (cycles.length > 0) {
    throw new Error(
      `Alias cycle detected in ${modeLabel}; variable IDs: ${cycles[0].join(", ")}.`
    );
  }
}

function buildModeGraph(records, modeId, variablesById) {
  const graph = new Map();
  for (const { variable } of records) {
    const value = variable.valuesByMode[modeId];
    if (value?.kind !== "alias") continue;
    const target = variablesById.get(value.targetVariableId);
    if (target?.variable.valuesByMode[modeId]) {
      graph.set(variable.id, [target.variable.id]);
    }
  }
  return graph;
}

function buildRoleGraph(records, role, selectionsByCollection, variablesById) {
  const graph = new Map();
  for (const { collection, variable } of records) {
    const sourceModeId = selectionsByCollection.get(collection.id)?.[role];
    if (!sourceModeId) continue;

    const value = variable.valuesByMode[sourceModeId];
    if (value?.kind !== "alias") continue;

    const target = variablesById.get(value.targetVariableId);
    const targetModeId = selectionsByCollection.get(target.collection.id)?.[
      role
    ];
    if (!targetModeId) {
      throw new Error(
        `Configured ${role} mode mapping is missing for an alias target collection.`
      );
    }
    if (!target.variable.valuesByMode[targetModeId]) {
      throw new Error(
        `Alias target variable ${target.variable.id} lacks its required ${role} mode value.`
      );
    }
    graph.set(variable.id, [target.variable.id]);
  }
  return graph;
}

export function inspectAliasMetadata(normalized) {
  const records = variableRecords(normalized);
  const variablesById = new Map(
    records.map(({ collection, variable }) => [
      variable.id,
      { collectionId: collection.id, variable }
    ])
  );
  let aliasCount = 0;
  let aliasesTargetingHiddenVariables = 0;

  for (const { variable } of records) {
    for (const value of Object.values(variable.valuesByMode)) {
      if (value.kind !== "alias") continue;
      aliasCount += 1;
      if (
        variablesById.get(value.targetVariableId)?.variable
          .hiddenFromPublishing === true
      ) {
        aliasesTargetingHiddenVariables += 1;
      }
    }
  }

  return { aliasCount, aliasesTargetingHiddenVariables };
}

export function validateAliases(normalized, selectionsByCollection = new Map()) {
  const records = variableRecords(normalized);
  const variablesById = new Map();

  for (const record of records) {
    if (variablesById.has(record.variable.id)) {
      throw new Error("Duplicate variable ID in normalized Figma data.");
    }
    variablesById.set(record.variable.id, record);
  }

  const modeIds = new Set();
  for (const { collection, variable } of records) {
    for (const [modeId, value] of Object.entries(variable.valuesByMode)) {
      modeIds.add(modeId);
      if (value.kind !== "alias") continue;

      const target = variablesById.get(value.targetVariableId);
      if (!target) {
        throw new Error(
          `Alias target is missing for variable ID ${variable.id} in mode ${modeId}.`
        );
      }
      if (target.variable.id === variable.id) {
        throw new Error(
          `Self-alias detected for variable ID ${variable.id} in mode ${modeId}.`
        );
      }
    }
    if (!collection.id) {
      throw new Error("Invalid collection identity in normalized Figma data.");
    }
  }

  for (const modeId of [...modeIds].sort(compareText)) {
    assertNoCycles(
      buildModeGraph(records, modeId, variablesById),
      `mode ${modeId}`
    );
  }

  for (const role of ["light", "dark"]) {
    assertNoCycles(
      buildRoleGraph(records, role, selectionsByCollection, variablesById),
      `${role} candidate mode`
    );
  }

  return inspectAliasMetadata(normalized);
}
