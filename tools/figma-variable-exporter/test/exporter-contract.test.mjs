import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { normalizeLocalVariablesResponse } from "../../token-pipeline/src/figma/normalizer.mjs";
import { validateExport } from "../validate-export.mjs";

const source = readFileSync(new URL("../code.js", import.meta.url), "utf8");
const fixture = new URL(
  "../../token-pipeline/test/fixtures/figma/local-variables.minimal.json",
  import.meta.url
);
const light = "mode-light";
const dark = "mode-dark";

function localRecords() {
  const { variableCollections, variables } = JSON.parse(readFileSync(fixture, "utf8")).meta;
  return {
    collections: Object.values(variableCollections),
    variables: Object.values(variables)
  };
}

function remoteRecords() {
  const collection = {
    id: "VariableCollectionId:remote",
    key: "remote-collection-key",
    name: "Library Primitives",
    modes: [{ modeId: "remote-mode", name: "Base" }],
    defaultModeId: "remote-mode",
    remote: true,
    hiddenFromPublishing: false
  };
  const target = {
    id: "VariableID:remote",
    key: "remote-variable-key",
    name: "Reference",
    variableCollectionId: collection.id,
    resolvedType: "COLOR",
    valuesByMode: { "remote-mode": { type: "VARIABLE_ALIAS", id: "VariableID:remote-end" } },
    remote: true,
    description: "Published reference",
    scopes: ["ALL_SCOPES"],
    hiddenFromPublishing: false
  };
  const end = {
    ...target,
    id: "VariableID:remote-end",
    key: "remote-end-key",
    name: "Literal",
    valuesByMode: { "remote-mode": { r: 0.1, g: 0.2, b: 0.3 } }
  };
  return { collection, target, end };
}

function restrictToReads(api) {
  return new Proxy(api, {
    get(target, key) {
      assert.ok(Object.hasOwn(target, key), `Unexpected Plugin API access: ${String(key)}`);
      return target[key];
    },
    set(_target, key) {
      assert.fail(`Unexpected Plugin API write: ${String(key)}`);
    }
  });
}

function createMock(
  records = localRecords(),
  {
    remoteVariables = [],
    remoteCollections = [],
    lookupVariable,
    lookupCollection,
    readLocalVariables,
    readLocalCollections
  } = {}
) {
  const messages = [];
  const calls = [];
  const ui = { postMessage: (message) => messages.push(message) };
  const figma = restrictToReads({
    showUI: () => {},
    ui,
    variables: restrictToReads({
      async getLocalVariableCollectionsAsync() {
        calls.push(["local collections"]);
        if (readLocalCollections) return readLocalCollections();
        return records.collections;
      },
      async getLocalVariablesAsync(...args) {
        calls.push(["local variables", ...args]);
        if (readLocalVariables) return readLocalVariables();
        return records.variables;
      },
      async getVariableByIdAsync(id) {
        calls.push(["variable by ID", id]);
        if (lookupVariable) return lookupVariable(id);
        return remoteVariables.find((variable) => variable.id === id) ?? null;
      },
      async getVariableCollectionByIdAsync(id) {
        calls.push(["collection by ID", id]);
        if (lookupCollection) return lookupCollection(id);
        return remoteCollections.find((collection) => collection.id === id) ?? null;
      }
    })
  });
  runInNewContext(source, { figma, __html__: "" });
  assert.equal(messages.length, 0);
  return {
    messages,
    calls,
    start: (requestId = 1) => ui.onmessage({ type: "export-variables", requestId })
  };
}

async function exportWithMock(records, options) {
  const mock = createMock(records, options);
  await mock.start();
  return { ...mock, message: mock.messages.at(-1) };
}

function parseExport(message) {
  assert.equal(message.type, "export-ready", message.message);
  return JSON.parse(message.json);
}

function validateFixture(response) {
  const collections = [{ id: "collection-color", modeIds: [light, dark] }];
  if (Object.hasOwn(response.meta.variableCollections, "VariableCollectionId:remote")) {
    collections.push({ id: "VariableCollectionId:remote", modeIds: ["remote-mode"] });
  }
  return validateExport(response, {
    collections,
    theme: { collectionId: "collection-color", lightModeId: light, darkModeId: dark }
  });
}

test("exports every local collection and variable with its original identity", async () => {
  const records = localRecords();
  records.collections.push({
    ...records.collections[0],
    id: "empty-collection",
    key: "empty-key",
    name: "Empty Collection",
    hiddenFromPublishing: true
  });

  const { message } = await exportWithMock(records);
  const payload = parseExport(message);
  assert.equal(payload.status, 200);
  assert.equal(payload.error, false);
  assert.equal(message.collectionCount, records.collections.length);
  assert.equal(message.variableCount, records.variables.length);
  for (const original of records.collections) {
    const exported = payload.meta.variableCollections[original.id];
    for (const field of ["id", "key", "name", "modes", "defaultModeId", "remote", "hiddenFromPublishing"]) {
      assert.deepEqual(exported[field], original[field]);
    }
  }
  for (const original of records.variables) {
    const exported = payload.meta.variables[original.id];
    for (const field of ["id", "key", "name", "variableCollectionId", "resolvedType", "description", "scopes", "remote", "hiddenFromPublishing"]) {
      assert.deepEqual(exported[field], original[field]);
    }
  }
});

test("preserves authored Light and Dark values and local aliases", async () => {
  const { message } = await exportWithMock();
  const { variables } = parseExport(message).meta;
  assert.deepEqual(variables["variable-primary"].valuesByMode, {
    [light]: { r: 0.1, g: 0.2, b: 0.3, a: 1 },
    [dark]: { r: 0.7, g: 0.8, b: 0.9, a: 1 }
  });
  assert.deepEqual(variables["variable-hidden-alias"].valuesByMode, {
    [light]: { type: "VARIABLE_ALIAS", id: "variable-hidden" },
    [dark]: { type: "VARIABLE_ALIAS", id: "variable-hidden" }
  });
});

test("does not fabricate missing Dark values and fails offline validation", async () => {
  const records = localRecords();
  delete records.variables[0].valuesByMode[dark];
  const { message } = await exportWithMock(records);
  const payload = parseExport(message);
  assert.equal(Object.hasOwn(payload.meta.variables["variable-primary"].valuesByMode, dark), false);
  assert.throws(() => validateFixture(payload), /variable-primary lacks its required dark mode value/);
});

test("reports a missing alias instead of offering a partial download", async () => {
  const records = localRecords();
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: "missing-id" };
  const { message } = await exportWithMock(records);
  assert.equal(message.type, "export-error");
  assert.match(message.message, /missing-id.*variable-primary.*mode-dark.*unavailable/);
  assert.equal(Object.hasOwn(message, "json"), false);
});

test("includes reachable remote alias chains without changing IDs or modes", async () => {
  const records = localRecords();
  const { collection, target, end } = remoteRecords();
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: target.id };
  const { message, calls } = await exportWithMock(records, {
    remoteVariables: [target, end, { ...end, id: "unused" }],
    remoteCollections: [collection]
  });
  const payload = parseExport(message);
  assert.equal(message.dependencyCount, 2);
  assert.deepEqual(payload.meta.variableCollections[collection.id], collection);
  assert.deepEqual(payload.meta.variables[target.id], target);
  assert.deepEqual(payload.meta.variables[end.id], end);
  assert.equal(Object.hasOwn(payload.meta.variables, "unused"), false);
  assert.deepEqual(calls.slice(2), [
    ["variable by ID", target.id],
    ["collection by ID", collection.id],
    ["variable by ID", end.id]
  ]);
  assert.equal(validateFixture(payload).aliasCount, 6);
});

test("reports an unavailable remote collection", async () => {
  const records = localRecords();
  const { target } = remoteRecords();
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: target.id };
  const { message } = await exportWithMock(records, { remoteVariables: [target] });
  assert.equal(message.type, "export-error");
  assert.match(message.message, /Collection VariableCollectionId:remote.*VariableID:remote.*unavailable/);
  assert.equal(Object.hasOwn(message, "json"), false);
});

test("produces deterministic JSON across API record and mode-map ordering", async () => {
  const records = localRecords();
  records.collections.push({ ...records.collections[0], id: "another-collection" });
  const first = await exportWithMock(records);
  records.collections.reverse();
  records.variables.reverse();
  for (const variable of records.variables) {
    variable.valuesByMode = Object.fromEntries(Object.entries(variable.valuesByMode).reverse());
  }
  const second = await exportWithMock(records);
  parseExport(first.message);
  parseExport(second.message);
  assert.equal(first.message.json, second.message.json);
});

test("accepts exported JSON in the existing normalizer and alias validator", async () => {
  const { message } = await exportWithMock();
  const payload = parseExport(message);
  const normalized = normalizeLocalVariablesResponse(payload);
  const [collection] = normalized.collections;
  assert.equal(normalized.schemaVersion, 1);
  assert.equal(collection.id, "collection-color");
  assert.deepEqual(
    collection.variables.find(({ id }) => id === "variable-primary-alias").valuesByMode[dark],
    { kind: "alias", targetVariableId: "variable-primary" }
  );
  assert.deepEqual(validateFixture(payload), {
    collectionCount: 1,
    variableCount: 5,
    hiddenCollectionCount: 0,
    hiddenVariableCount: 1,
    aliasCount: 4,
    aliasesTargetingHiddenVariables: 2,
    missingModeValueCount: 0,
    modeCombinationsChecked: 2,
    collections: [{
      id: "collection-color",
      name: "Color",
      modes: [{ id: dark, name: "Dark" }, { id: light, name: "Light" }]
    }],
    themedCollections: [{
      collectionId: "collection-color",
      light: { id: light, name: "Light" },
      dark: { id: dark, name: "Dark" }
    }]
  });
  delete payload.meta.variables["variable-hidden"];
  assert.throws(() => validateFixture(payload), /Alias target is missing/);
});

function fourCollectionFixture() {
  const response = JSON.parse(readFileSync(fixture, "utf8"));
  const theme = response.meta.variableCollections["collection-color"];
  theme.modes = [
    { modeId: light, name: "Day" },
    { modeId: "light-high", name: "Light High Contrast" },
    { modeId: "light-medium", name: "Light Medium Contrast" },
    { modeId: dark, name: "Night" },
    { modeId: "dark-high", name: "Dark High Contrast" },
    { modeId: "dark-medium", name: "Dark Medium Contrast" }
  ];
  for (const variable of Object.values(response.meta.variables)) {
    for (const id of ["light-high", "light-medium"]) {
      variable.valuesByMode[id] = structuredClone(variable.valuesByMode[light]);
    }
    for (const id of ["dark-high", "dark-medium"]) {
      variable.valuesByMode[id] = structuredClone(variable.valuesByMode[dark]);
    }
  }
  const collection = (id, name, modes) => ({
    id,
    name,
    key: `${id}-key`,
    defaultModeId: modes[0].modeId,
    modes,
    remote: false,
    hiddenFromPublishing: false
  });
  response.meta.variableCollections.font = collection("font", "Font theme", [
    { modeId: "font-baseline", name: "Baseline" },
    { modeId: "font-wireframe", name: "Wireframe" }
  ]);
  response.meta.variableCollections.typescale = collection("typescale", "Typescale", [
    { modeId: "type-baseline", name: "Baseline" }
  ]);
  response.meta.variableCollections.shape = collection("shape", "Shape", [
    { modeId: "shape-baseline", name: "Baseline" }
  ]);
  const variable = (id, collectionId, valuesByMode) => ({
    id,
    key: `${id}-key`,
    name: id,
    variableCollectionId: collectionId,
    resolvedType: "STRING",
    description: "",
    scopes: ["ALL_SCOPES"],
    remote: false,
    hiddenFromPublishing: false,
    valuesByMode
  });
  response.meta.variables["font-variable"] = variable("font-variable", "font", {
    "font-baseline": "Primary",
    "font-wireframe": "Wireframe"
  });
  response.meta.variables["type-variable"] = variable("type-variable", "typescale", {
    "type-baseline": { type: "VARIABLE_ALIAS", id: "font-variable" }
  });
  response.meta.variables["shape-variable"] = variable("shape-variable", "shape", {
    "shape-baseline": "Rounded"
  });
  return response;
}

const fourCollectionConfig = {
  collections: [
    { id: "font", modeIds: ["font-baseline", "font-wireframe"] },
    { id: "typescale", modeIds: ["type-baseline"] },
    { id: "shape", modeIds: ["shape-baseline"] },
    { id: "collection-color", modeIds: [light, "light-high", "light-medium", dark, "dark-high", "dark-medium"] }
  ],
  theme: { collectionId: "collection-color", lightModeId: light, darkModeId: dark }
};

test("validates four configured collections and preserves every authored mode and value", () => {
  const response = fourCollectionFixture();
  const before = structuredClone(response);
  const report = validateExport(response, fourCollectionConfig);
  const normalized = normalizeLocalVariablesResponse(response);
  assert.equal(report.collectionCount, 4);
  assert.equal(report.variableCount, 8);
  assert.equal(report.modeCombinationsChecked, 12);
  assert.equal(report.missingModeValueCount, 0);
  assert.equal(report.aliasCount, 13);
  assert.deepEqual(report.themedCollections[0].light, { id: light, name: "Day" });
  assert.deepEqual(report.themedCollections[0].dark, { id: dark, name: "Night" });
  for (const collection of normalized.collections) {
    const rawCollection = response.meta.variableCollections[collection.id];
    assert.deepEqual(
      collection.modes,
      rawCollection.modes.map(({ modeId, name }) => ({ id: modeId, name }))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
    );
    for (const variable of collection.variables) {
      const original = response.meta.variables[variable.id];
      for (const [modeId, value] of Object.entries(original.valuesByMode)) {
        const actual = variable.valuesByMode[modeId];
        if (value?.type === "VARIABLE_ALIAS") {
          assert.deepEqual(actual, { kind: "alias", targetVariableId: value.id });
        } else {
          assert.equal(actual.kind, "literal");
          assert.deepEqual(actual.value, value);
        }
      }
    }
  }
  assert.deepEqual(response, before);
});

test("rejects a missing configured Light or Dark mode without name inference", () => {
  for (const id of [light, dark]) {
    const response = fourCollectionFixture();
    const theme = response.meta.variableCollections["collection-color"];
    theme.modes = theme.modes.filter(({ modeId }) => modeId !== id);
    if (theme.defaultModeId === id) theme.defaultModeId = dark;
    for (const variable of Object.values(response.meta.variables)) {
      if (variable.variableCollectionId === theme.id) delete variable.valuesByMode[id];
    }
    assert.throws(
      () => validateExport(response, fourCollectionConfig),
      new RegExp(`Configured mode ${id} is absent`)
    );
  }
});

test("rejects missing contrast and font Baseline or Wireframe values", () => {
  for (const [variableId, modeId] of [
    ["variable-primary", "light-high"],
    ["variable-primary", "dark-medium"],
    ["font-variable", "font-baseline"],
    ["font-variable", "font-wireframe"]
  ]) {
    const response = fourCollectionFixture();
    delete response.meta.variables[variableId].valuesByMode[modeId];
    assert.throws(
      () => validateExport(response, fourCollectionConfig),
      new RegExp(`Variable ${variableId} lacks its value for mode ${modeId}`)
    );
  }
});

test("validates cross-collection aliases and rejects a cycle in an alternate mode", () => {
  const response = fourCollectionFixture();
  assert.equal(validateExport(response, fourCollectionConfig).aliasCount, 13);
  response.meta.variables["font-variable"].valuesByMode["font-wireframe"] = {
    type: "VARIABLE_ALIAS",
    id: "type-variable"
  };
  assert.throws(
    () => validateExport(response, fourCollectionConfig),
    /Alias cycle detected/
  );
  delete response.meta.variables["font-variable"];
  assert.throws(
    () => validateExport(response, fourCollectionConfig),
    /Alias target is missing/
  );
});

test("requires explicit configured collection and mode IDs for synthetic layouts", () => {
  const response = fourCollectionFixture();
  assert.throws(() => validateExport(response), /Configured collection .* is absent/);
  const missingCollection = structuredClone(fourCollectionConfig);
  missingCollection.collections = missingCollection.collections.filter(({ id }) => id !== "font");
  assert.throws(() => validateExport(response, missingCollection), /Collection font is not configured/);
  const missingMode = structuredClone(fourCollectionConfig);
  missingMode.collections.find(({ id }) => id === "font").modeIds.pop();
  assert.throws(() => validateExport(response, missingMode), /font-wireframe.*not configured/);
});

test("validation summary is deterministic regardless of collection, variable, and mode ordering", () => {
  const response = fourCollectionFixture();
  const reordered = structuredClone(response);
  reordered.meta.variableCollections = Object.fromEntries(
    Object.entries(reordered.meta.variableCollections).reverse()
  );
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  for (const collection of Object.values(reordered.meta.variableCollections)) {
    collection.modes.reverse();
  }
  for (const variable of Object.values(reordered.meta.variables)) {
    variable.valuesByMode = Object.fromEntries(Object.entries(variable.valuesByMode).reverse());
  }
  assert.deepEqual(
    validateExport(response, fourCollectionConfig),
    validateExport(reordered, fourCollectionConfig)
  );
});

test("reads document variables without making document modifications", async () => {
  const records = localRecords();
  const before = structuredClone(records);
  const { message, calls } = await exportWithMock(records);
  parseExport(message);
  assert.deepEqual(records, before);
  assert.deepEqual(calls, [["local collections"], ["local variables"]]);
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

async function waitFor(condition) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.fail("Expected mock activity did not occur.");
}

test("starts both local reads concurrently and rejects repeated export requests", async () => {
  const records = localRecords();
  const gate = deferred();
  const mock = createMock(records, {
    readLocalVariables: async () => { await gate.promise; return records.variables; },
    readLocalCollections: async () => { await gate.promise; return records.collections; }
  });
  const running = mock.start();
  assert.deepEqual(mock.calls, [["local collections"], ["local variables"]]);
  await mock.start(2);
  assert.equal(mock.messages.some(({ requestId }) => requestId === 2), false);
  gate.resolve();
  await running;
  parseExport(mock.messages.at(-1));
});

test("large collections deduplicate aliases and bound concurrent in-flight lookups", async () => {
  const records = localRecords();
  const template = records.variables[0];
  const { collection, end } = remoteRecords();
  const targets = Array.from({ length: 8 }, (_, index) => ({
    ...end,
    id: `remote-${index}`,
    key: `key-${index}`,
    name: `Remote ${index}`
  }));
  records.variables = Array.from({ length: 1000 }, (_, index) => ({
    ...template,
    id: `local-${index}`,
    name: `Local ${index}`,
    valuesByMode: {
      [light]: { type: "VARIABLE_ALIAS", id: targets[index % targets.length].id },
      [dark]: { type: "VARIABLE_ALIAS", id: targets[0].id }
    }
  }));
  const before = structuredClone(records);
  const variableGate = deferred();
  const collectionGate = deferred();
  let active = 0;
  let maximum = 0;
  const monitor = async (gate, result) => {
    active += 1;
    maximum = Math.max(maximum, active);
    try {
      await gate.promise;
      return result;
    } finally {
      active -= 1;
    }
  };
  const mock = createMock(records, {
    lookupVariable: (id) => monitor(variableGate, targets.find((target) => target.id === id)),
    lookupCollection: () => monitor(collectionGate, collection)
  });
  const running = mock.start();
  await waitFor(() => mock.calls.filter(([kind]) => kind === "variable by ID").length === 4);
  assert.equal(active, 4);
  await mock.start(2);
  variableGate.resolve();
  await waitFor(() => mock.calls.some(([kind]) => kind === "collection by ID"));
  assert.equal(mock.calls.filter(([kind]) => kind === "collection by ID").length, 1);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mock.calls.filter(([kind]) => kind === "collection by ID").length, 1);
  collectionGate.resolve();
  await running;

  const payload = parseExport(mock.messages.at(-1));
  assert.equal(Object.keys(payload.meta.variables).length, 1008);
  assert.equal(payload.meta.variables["local-0"].valuesByMode[dark].id, targets[0].id);
  assert.equal(maximum, 4);
  assert.equal(mock.calls.filter(([kind]) => kind === "variable by ID").length, 8);
  assert.equal(mock.calls.filter(([kind]) => kind === "collection by ID").length, 1);
  assert.equal(mock.messages.some((message) => message.requestId === 2), false);
  assert.deepEqual(records, before);
  assert.equal(validateFixture(payload).variableCount, 1008);
  assert.ok(mock.messages.length < 40, "progress updates should be throttled");
});

test("circular dependency traversal terminates and offline validation rejects the cycle", async () => {
  const records = localRecords();
  const { collection, target, end } = remoteRecords();
  end.valuesByMode["remote-mode"] = { type: "VARIABLE_ALIAS", id: target.id };
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: target.id };
  const { message, calls } = await exportWithMock(records, {
    remoteVariables: [target, end],
    remoteCollections: [collection]
  });
  const payload = parseExport(message);
  assert.equal(calls.filter(([kind]) => kind === "variable by ID").length, 2);
  assert.throws(() => validateFixture(payload), /Alias cycle detected/);
});

test("rejected remote variable and collection lookups report failures", async () => {
  const { collection, target, end } = remoteRecords();
  const records = localRecords();
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: target.id };
  const first = await exportWithMock(records, {
    lookupVariable: async () => { throw new Error("variable lookup failed"); }
  });
  assert.equal(first.message.type, "export-error");
  assert.match(first.message.message, /variable lookup failed/);
  assert.equal(first.messages.some(({ type }) => type === "export-ready"), false);

  const second = await exportWithMock(records, {
    remoteVariables: [target, end],
    lookupCollection: async (id) => {
      assert.equal(id, collection.id);
      throw new Error("collection lookup failed");
    }
  });
  assert.equal(second.message.type, "export-error");
  assert.match(second.message.message, /collection lookup failed/);
  assert.equal(second.messages.some(({ type }) => type === "export-ready"), false);
});

test("failure is reported while another lookup remains pending and retry stays blocked", async () => {
  const records = localRecords();
  const gate = deferred();
  records.variables[0].valuesByMode[light] = { type: "VARIABLE_ALIAS", id: "slow" };
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: "broken" };
  const mock = createMock(records, {
    lookupVariable: async (id) => {
      if (id === "slow") {
        await gate.promise;
        return null;
      }
      throw new Error("lookup failed");
    }
  });
  await mock.start();
  assert.equal(mock.messages.at(-1).type, "export-error");
  assert.match(mock.messages.at(-1).message, /lookup failed/);
  await mock.start(2);
  assert.equal(mock.messages.some(({ requestId }) => requestId === 2), false);
  gate.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(mock.messages.at(-1).type, "export-error");
  assert.equal(mock.messages.some(({ type }) => type === "export-ready"), false);
});

test("reports phases and actual counts before completion or failure", async () => {
  const { collection, target, end } = remoteRecords();
  const records = localRecords();
  records.variables[0].valuesByMode[dark] = { type: "VARIABLE_ALIAS", id: target.id };
  const success = await exportWithMock(records, {
    remoteVariables: [target, end],
    remoteCollections: [collection]
  });
  const progress = success.messages.filter(({ type }) => type === "export-progress");
  assert.deepEqual(progress.map(({ phase }) => phase), [
    "reading-local",
    "processing-local",
    "processing-local",
    "resolving-remote",
    "resolving-remote",
    "preparing-json"
  ]);
  assert.equal(progress[1].completed, 0);
  assert.equal(progress[2].completed, 5);
  assert.equal(progress[2].total, 5);
  assert.equal(progress[3].total, 1);
  assert.equal(progress[4].completed, 2);
  assert.equal(progress[4].total, 2);
  assert.equal(success.message.type, "export-ready");
  assert.equal(success.messages.every(({ requestId }) => requestId === 1), true);

  const failure = await exportWithMock(records);
  assert.equal(failure.message.type, "export-error");
  assert.equal(failure.messages.some(({ phase }) => phase === "resolving-remote"), true);
  assert.equal(failure.messages.some(({ phase }) => phase === "preparing-json"), false);
});

function uiHarness() {
  const html = readFileSync(new URL("../ui.html", import.meta.url), "utf8");
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const elements = Object.fromEntries(["export", "download", "status", "error"].map((id) => [
    id,
    {
      disabled: id === "download",
      textContent: "",
      addEventListener(_type, callback) { this.click = callback; }
    }
  ]));
  const timers = new Map();
  const outgoing = [];
  let timerId = 0;
  let receive;
  const parent = { postMessage: (message) => outgoing.push(message) };
  const context = {
    document: {
      getElementById: (id) => elements[id],
      createElement: () => ({ click() {}, remove() {} }),
      body: { append() {} }
    },
    window: { addEventListener: (_type, callback) => { receive = callback; } },
    parent,
    setTimeout: (callback, delay) => {
      const id = ++timerId;
      timers.set(id, { callback, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    URL: { createObjectURL: () => "blob:test", revokeObjectURL() {} },
    Blob
  };
  runInNewContext(script, context);
  return {
    elements,
    outgoing,
    send: (message) => receive({ source: {}, data: { pluginMessage: message } }),
    fireWatchdog: () => {
      const entry = [...timers.entries()].find(([, timer]) => timer.delay === 30000);
      assert.ok(entry, "Expected active watchdog");
      timers.delete(entry[0]);
      entry[1].callback();
    }
  };
}

test("UI accepts documented bridge messages and displays progress and success", () => {
  const ui = uiHarness();
  ui.elements.export.click();
  ui.elements.export.click();
  assert.equal(ui.outgoing.length, 1);
  assert.equal(ui.outgoing[0].pluginMessage.type, "export-variables");
  const requestId = ui.outgoing[0].pluginMessage.requestId;
  ui.send({ type: "export-progress", requestId, phase: "processing-local", completed: 3, total: 5 });
  assert.match(ui.elements.status.textContent, /3 \/ 5/);
  ui.send({ type: "export-progress", requestId, phase: "resolving-remote", completed: 2, total: 4 });
  assert.match(ui.elements.status.textContent, /2 processed, 4 discovered/);
  ui.send({ type: "export-progress", requestId, phase: "unexpected" });
  assert.match(ui.elements.status.textContent, /2 processed/);
  ui.send({ type: "export-ready", requestId, json: "{}", collectionCount: 1, variableCount: 2, dependencyCount: 1 });
  assert.match(ui.elements.status.textContent, /Export complete/);
  assert.equal(ui.elements.download.disabled, false);
  assert.equal(ui.elements.export.disabled, false);
});

test("UI displays failure and prevents overlapping retries", () => {
  const ui = uiHarness();
  ui.elements.export.click();
  ui.send({ type: "export-error", requestId: 1, message: "Remote target unavailable." });
  assert.equal(ui.elements.status.textContent, "Export failed.");
  assert.match(ui.elements.error.textContent, /Remote target unavailable/);
  assert.match(ui.elements.error.textContent, /reopen/);
  assert.equal(ui.elements.download.disabled, true);
  ui.elements.export.click();
  assert.equal(ui.outgoing.length, 1);
  ui.send({ type: "export-ready", requestId: 1, json: "{}", collectionCount: 1, variableCount: 1, dependencyCount: 0 });
  assert.equal(ui.elements.download.disabled, true);
});

test("UI warns on stall without claiming cancellation and ignores late messages", () => {
  const ui = uiHarness();
  ui.elements.export.click();
  ui.send({ type: "export-progress", requestId: 1, phase: "reading-local" });
  ui.fireWatchdog();
  assert.match(ui.elements.status.textContent, /stalled/);
  assert.match(ui.elements.error.textContent, /not been cancelled/);
  ui.elements.export.click();
  assert.equal(ui.outgoing.length, 1);
  ui.send({ type: "export-progress", requestId: 1, phase: "preparing-json" });
  ui.send({ type: "export-ready", requestId: 1, json: "{}", collectionCount: 1, variableCount: 1, dependencyCount: 0 });
  ui.send({ type: "export-error", requestId: 1, message: "late error" });
  assert.match(ui.elements.status.textContent, /stalled/);
  assert.equal(ui.elements.download.disabled, true);
});

test("UI ignores malformed, unknown, and stale messages", () => {
  const ui = uiHarness();
  ui.elements.export.click();
  ui.send({ type: "export-ready", requestId: 2, json: "{}", collectionCount: 1, variableCount: 1, dependencyCount: 0 });
  ui.send({ type: "export-ready", requestId: 1, json: "{}", collectionCount: -1, variableCount: 1, dependencyCount: 0 });
  ui.send({ type: "export-progress", requestId: 1, phase: "processing-local", completed: 6, total: 5 });
  ui.send({ type: "unknown", requestId: 1 });
  assert.equal(ui.elements.status.textContent, "Reading variables...");
  assert.equal(ui.elements.download.disabled, true);
  ui.fireWatchdog();
  assert.match(ui.elements.status.textContent, /stalled/);
});
