function byId([left], [right]) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function collectionRecord(collection) {
  return {
    id: collection.id,
    key: collection.key,
    name: collection.name,
    defaultModeId: collection.defaultModeId,
    modes: collection.modes.map(({ modeId, name }) => ({ modeId, name })),
    remote: collection.remote,
    hiddenFromPublishing: collection.hiddenFromPublishing
  };
}

function variableRecord(variable) {
  return {
    id: variable.id,
    key: variable.key,
    name: variable.name,
    variableCollectionId: variable.variableCollectionId,
    resolvedType: variable.resolvedType,
    valuesByMode: Object.fromEntries(
      Object.entries(variable.valuesByMode).sort(byId)
    ),
    description: variable.description,
    scopes: variable.scopes,
    remote: variable.remote,
    hiddenFromPublishing: variable.hiddenFromPublishing
  };
}

const CONCURRENCY = 4;
const PROGRESS_INTERVAL = 50;
const PROGRESS_INTERVAL_MS = 1000;

async function exportVariables(requestId) {
  let stopped = false;
  let lastProgressAt = 0;
  function progress(phase, completed, total) {
    if (!stopped) {
      lastProgressAt = Date.now();
      figma.ui.postMessage({ type: "export-progress", requestId, phase, completed, total });
    }
  }

  progress("reading-local");
  const [localCollections, localVariables] = await Promise.all([
    figma.variables.getLocalVariableCollectionsAsync(),
    figma.variables.getLocalVariablesAsync()
  ]);
  const collections = new Map(
    localCollections.map((collection) => [collection.id, collectionRecord(collection)])
  );
  const variables = new Map(
    localVariables.map((variable) => [variable.id, variableRecord(variable)])
  );
  const localVariableCount = variables.size;
  const variableCache = new Map(
    [...variables].map(([id, variable]) => [id, Promise.resolve(variable)])
  );
  const collectionCache = new Map(
    [...collections].map(([id, collection]) => [id, Promise.resolve(collection)])
  );
  const queue = [];
  const scheduled = new Set(variables.keys());

  function getVariable(id) {
    if (!variableCache.has(id)) {
      variableCache.set(id, Promise.resolve()
        .then(() => figma.variables.getVariableByIdAsync(id))
        .then((variable) => {
          if (!variable || variable.id !== id) return null;
          const record = variableRecord(variable);
          variables.set(id, record);
          return record;
        }));
    }
    return variableCache.get(id);
  }

  function getCollection(id) {
    if (!collectionCache.has(id)) {
      collectionCache.set(id, Promise.resolve()
        .then(() => figma.variables.getVariableCollectionByIdAsync(id))
        .then((collection) => {
          if (!collection || collection.id !== id) return null;
          const record = collectionRecord(collection);
          collections.set(id, record);
          return record;
        }));
    }
    return collectionCache.get(id);
  }

  async function processVariable(variable) {
    let collection;
    try {
      collection = await getCollection(variable.variableCollectionId);
    } catch (error) {
      throw new Error(`Collection ${variable.variableCollectionId} for variable ${variable.id} could not be read: ${String(error)}.`);
    }
    if (!collection) {
      throw new Error(`Collection ${variable.variableCollectionId} for variable ${variable.id} is unavailable.`);
    }
    const modeIds = new Set(collection.modes.map(({ modeId }) => modeId));
    for (const [modeId, value] of Object.entries(variable.valuesByMode)) {
      if (!modeIds.has(modeId)) {
        throw new Error(`Variable ${variable.id} has a value for unknown mode ${modeId}.`);
      }
      if (value?.type !== "VARIABLE_ALIAS") continue;
      if (typeof value.id !== "string" || value.id.length === 0) {
        throw new Error(`Malformed alias for variable ${variable.id} in mode ${modeId}.`);
      }
      if (!scheduled.has(value.id)) {
        scheduled.add(value.id);
        queue.push({ id: value.id, sourceId: variable.id, modeId });
      }
    }
  }

  async function processBatch(items, process, phase, completed, total) {
    try {
      await Promise.all(items.map(async (item) => {
        await process(item);
        completed.count += 1;
        if (
          completed.count % PROGRESS_INTERVAL === 0 ||
          Date.now() - lastProgressAt >= PROGRESS_INTERVAL_MS
        ) {
          progress(phase, completed.count, total());
        }
      }));
    } catch (error) {
      stopped = true;
      throw error;
    }
  }

  progress("processing-local", 0, localVariableCount);
  const localQueue = [...variables.values()];
  const localCompleted = { count: 0 };
  for (let index = 0; index < localQueue.length; index += CONCURRENCY) {
    await processBatch(
      localQueue.slice(index, index + CONCURRENCY),
      processVariable,
      "processing-local",
      localCompleted,
      () => localVariableCount
    );
  }
  progress("processing-local", localCompleted.count, localVariableCount);

  progress("resolving-remote", 0, queue.length);
  const remoteCompleted = { count: 0 };
  for (let index = 0; index < queue.length;) {
    const batch = queue.slice(index, index + CONCURRENCY);
    index += batch.length;
    await processBatch(
      batch,
      async ({ id, sourceId, modeId }) => {
        let variable;
        try {
          variable = await getVariable(id);
        } catch (error) {
          throw new Error(`Alias target ${id} for variable ${sourceId} in mode ${modeId} could not be read: ${String(error)}.`);
        }
        if (!variable) {
          throw new Error(`Alias target ${id} for variable ${sourceId} in mode ${modeId} is unavailable.`);
        }
        await processVariable(variable);
      },
      "resolving-remote",
      remoteCompleted,
      () => queue.length
    );
  }
  progress("resolving-remote", remoteCompleted.count, queue.length);

  progress("preparing-json");
  const payload = {
    status: 200,
    error: false,
    meta: {
      variableCollections: Object.fromEntries([...collections].sort(byId)),
      variables: Object.fromEntries([...variables].sort(byId))
    }
  };
  figma.ui.postMessage({
    type: "export-ready",
    requestId,
    json: `${JSON.stringify(payload, null, 2)}\n`,
    collectionCount: collections.size,
    variableCount: variables.size,
    dependencyCount: variables.size - localVariableCount
  });
}

figma.showUI(__html__, { width: 360, height: 220, themeColors: true });

let busy = false;
figma.ui.onmessage = async (message) => {
  if (
    message?.type !== "export-variables" ||
    !Number.isSafeInteger(message.requestId) ||
    message.requestId < 1 ||
    busy
  ) return;
  busy = true;
  try {
    await exportVariables(message.requestId);
    busy = false;
  } catch (error) {
    figma.ui.postMessage({
      type: "export-error",
      requestId: message.requestId,
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
