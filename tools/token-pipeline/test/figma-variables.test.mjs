import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { validateArtifactsRoot } from "../src/core/artifact-path.mjs";
import {
  analyzeVariableNames,
  normalizeLocalVariablesResponse,
  normalizedCounts,
  serializeNormalizedVariables,
  unsupportedCandidateTypes
} from "../src/figma/normalizer.mjs";
import {
  inspectAliasMetadata,
  validateAliases
} from "../src/figma/alias-validator.mjs";
import {
  resolveModeIdByName,
  selectCandidateModes
} from "../src/figma/mode-selector.mjs";
import {
  checkOfflineFixture
} from "../src/figma/cli.mjs";

const testDirectory = path.dirname(fileURLToPath(import.meta.url));
const fixtureDirectory = path.join(testDirectory, "fixtures", "figma");
const pipelineRoot = path.resolve(testDirectory, "..");
const repositoryRoot = path.resolve(pipelineRoot, "..", "..");
const currentCss = path.join(
  repositoryRoot,
  "packages",
  "tokens",
  "src",
  "pulse-light.css"
);
const lightModeId = "mode-light";
const darkModeId = "mode-dark";

function readFixture(name) {
  return JSON.parse(
    fs.readFileSync(path.join(fixtureDirectory, name), "utf8")
  );
}

function normalizeFixture(name = "local-variables.minimal.json") {
  return normalizeLocalVariablesResponse(readFixture(name));
}

function selectionMap(normalized) {
  const selections = new Map();
  for (const collection of normalized.collections) {
    const selection = selectCandidateModes(
      collection,
      lightModeId,
      darkModeId
    );
    selections.set(collection.id, {
      light: selection.light.id,
      dark: selection.dark.id
    });
  }
  return selections;
}

function clone(value) {
  return structuredClone(value);
}

function sha256(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

test("normalization is deterministic across response map and array ordering", () => {
  const raw = readFixture("local-variables.minimal.json");
  const reordered = clone(raw);
  reordered.meta.variableCollections = Object.fromEntries(
    Object.entries(reordered.meta.variableCollections).reverse()
  );
  reordered.meta.variables = Object.fromEntries(
    Object.entries(reordered.meta.variables).reverse()
  );
  for (const collection of Object.values(
    reordered.meta.variableCollections
  )) {
    collection.modes.reverse();
  }
  for (const variable of Object.values(reordered.meta.variables)) {
    variable.scopes?.reverse();
    variable.valuesByMode = Object.fromEntries(
      Object.entries(variable.valuesByMode).reverse()
    );
  }

  assert.equal(
    serializeNormalizedVariables(normalizeLocalVariablesResponse(raw)),
    serializeNormalizedVariables(normalizeLocalVariablesResponse(reordered))
  );
});

test("normalization records schema and stable source metadata", () => {
  const normalized = normalizeFixture();

  assert.equal(normalized.schemaVersion, 1);
  assert.deepEqual(normalized.source, {
    provider: "figma",
    id: "pulse-foundations"
  });
  assert.equal(normalized.collections[0].id, "collection-color");
});

test("collections, modes, and variables are deterministically ordered", () => {
  const raw = readFixture("local-variables.minimal.json");
  const secondCollection = clone(raw.meta.variableCollections["collection-color"]);
  secondCollection.id = "collection-alpha";
  secondCollection.key = "collection-key-alpha";
  secondCollection.name = "A Color";
  secondCollection.modes = [
    { modeId: "alpha-dark", name: "Night" },
    { modeId: "alpha-light", name: "Day" }
  ];
  secondCollection.defaultModeId = "alpha-light";
  secondCollection.variableIds = [];
  raw.meta.variableCollections["collection-alpha"] = secondCollection;

  const normalized = normalizeLocalVariablesResponse(raw);
  const collection = normalized.collections[0];

  assert.deepEqual(
    normalized.collections.map((entry) => entry.id),
    ["collection-alpha", "collection-color"]
  );
  assert.deepEqual(
    collection.modes.map((mode) => mode.id),
    ["alpha-dark", "alpha-light"]
  );
  assert.deepEqual(
    normalized.collections[1].variables.map((variable) => variable.id),
    [
      "variable-hidden",
      "variable-hidden-alias",
      "variable-primary",
      "variable-primary-alias",
      "variable-secondary"
    ]
  );
});

test("literal color values are preserved and aliases remain ID-based", () => {
  const normalized = normalizeFixture();
  const collection = normalized.collections[0];
  const primary = collection.variables.find(
    (variable) => variable.id === "variable-primary"
  );
  const alias = collection.variables.find(
    (variable) => variable.id === "variable-primary-alias"
  );

  assert.deepEqual(primary.valuesByMode[lightModeId], {
    kind: "literal",
    value: { a: 1, b: 0.3, g: 0.2, r: 0.1 }
  });
  assert.deepEqual(alias.valuesByMode[lightModeId], {
    kind: "alias",
    targetVariableId: "variable-primary"
  });
});

test("mode selection uses exact configured IDs and preserves original names", () => {
  const collection = normalizeFixture().collections[0];
  const selected = selectCandidateModes(
    collection,
    lightModeId,
    darkModeId
  );

  assert.deepEqual(selected, {
    light: { id: lightModeId, name: "Light" },
    dark: { id: darkModeId, name: "Dark" }
  });
});

test("mode selection rejects a missing light mode", () => {
  const collection = normalizeFixture().collections[0];

  assert.throws(
    () => selectCandidateModes(collection, "absent-light", darkModeId),
    /light mode ID is absent/
  );
});

test("mode selection rejects a missing dark mode", () => {
  const collection = normalizeFixture().collections[0];

  assert.throws(
    () => selectCandidateModes(collection, lightModeId, "absent-dark"),
    /dark mode ID is absent/
  );
});

test("mode selection rejects identical light and dark IDs", () => {
  const collection = normalizeFixture().collections[0];

  assert.throws(
    () => selectCandidateModes(collection, lightModeId, lightModeId),
    /must be different/
  );
});

test("mode selection rejects a variable missing its required dark value", () => {
  const normalized = normalizeFixture("missing-dark-value.json");

  assert.throws(
    () =>
      selectCandidateModes(
        normalized.collections[0],
        lightModeId,
        darkModeId
      ),
    /lacks its required dark mode value/
  );
});

test("mode name setup lookup is exact and rejects ambiguous names", () => {
  const collection = normalizeFixture().collections[0];
  assert.equal(resolveModeIdByName(collection, "Light"), lightModeId);

  const duplicateNameCollection = clone(collection);
  duplicateNameCollection.modes.push({
    id: "mode-light-alternate",
    name: "Light"
  });
  assert.throws(
    () => resolveModeIdByName(duplicateNameCollection, "Light"),
    /exactly one mode/
  );
});

test("missing alias targets fail without printing the target value", () => {
  const normalized = normalizeFixture("missing-alias-target.json");
  const targetMarker = "FILE_KEY_MUST_NOT_APPEAR";
  for (const variable of normalized.collections[0].variables) {
    for (const value of Object.values(variable.valuesByMode)) {
      if (value.kind === "alias") value.targetVariableId = targetMarker;
    }
  }

  assert.throws(
    () => validateAliases(normalized, selectionMap(normalized)),
    (error) => {
      assert.match(error.message, /Alias target is missing/);
      assert.equal(error.message.includes(targetMarker), false);
      return true;
    }
  );
});

test("alias cycles fail with all involved IDs in deterministic order", () => {
  const normalized = normalizeFixture("alias-cycle.json");

  assert.throws(
    () => validateAliases(normalized, selectionMap(normalized)),
    (error) => {
      assert.match(error.message, /Alias cycle detected/);
      assert.ok(
        error.message.indexOf("variable-first") <
          error.message.indexOf("variable-second")
      );
      return true;
    }
  );
});

test("self-aliases are rejected", () => {
  const raw = readFixture("local-variables.minimal.json");
  raw.meta.variables["variable-primary-alias"].valuesByMode[lightModeId] = {
    type: "VARIABLE_ALIAS",
    id: "variable-primary-alias"
  };
  const normalized = normalizeLocalVariablesResponse(raw);

  assert.throws(
    () => validateAliases(normalized, selectionMap(normalized)),
    /Self-alias detected/
  );
});

test("duplicate source names are reported within a collection", () => {
  const normalized = normalizeFixture("duplicate-name.json");
  const result = analyzeVariableNames(normalized);

  assert.equal(result.duplicateSourceNames.length, 1);
  assert.equal(result.duplicateSourceNames[0].name, "Schemes/Primary");
});

test("distinct source names that normalize alike are reported separately", () => {
  const raw = readFixture("duplicate-name.json");
  raw.meta.variables["variable-second"].name = "Schemes-Primary";
  const normalized = normalizeLocalVariablesResponse(raw);
  const result = analyzeVariableNames(normalized);

  assert.equal(result.duplicateSourceNames.length, 0);
  assert.equal(result.normalizedNameCollisions.length, 1);
  assert.equal(
    result.normalizedNameCollisions[0].emittedName,
    "--schemes-primary"
  );
});

test("BOOLEAN, FLOAT, and STRING values are preserved and reported unsupported", () => {
  const normalized = normalizeFixture("unsupported-type.json");
  const variables = normalized.collections[0].variables;

  assert.deepEqual(
    variables.map((variable) => variable.resolvedType),
    ["BOOLEAN", "FLOAT", "STRING"]
  );
  assert.deepEqual(
    variables.map((variable) => variable.valuesByMode[lightModeId].value),
    [true, 1.25, "Primary"]
  );
  assert.equal(unsupportedCandidateTypes(normalized).length, 3);
});

test("hidden metadata and aliases targeting hidden variables are preserved", () => {
  const normalized = normalizeFixture();
  const collection = normalized.collections[0];
  const hidden = collection.variables.find(
    (variable) => variable.id === "variable-hidden"
  );
  const alias = collection.variables.find(
    (variable) => variable.id === "variable-hidden-alias"
  );
  const counts = normalizedCounts(normalized);
  const aliasMetadata = inspectAliasMetadata(normalized);

  assert.equal(collection.hiddenFromPublishing, false);
  assert.equal(hidden.hiddenFromPublishing, true);
  assert.equal(alias.valuesByMode[lightModeId].targetVariableId, hidden.id);
  assert.equal(counts.hiddenCollectionCount, 0);
  assert.equal(counts.hiddenVariableCount, 1);
  assert.equal(aliasMetadata.aliasesTargetingHiddenVariables, 2);
});

test("descriptions and scopes survive normalization with stable scope order", () => {
  const normalized = normalizeFixture();
  const primary = normalized.collections[0].variables.find(
    (variable) => variable.id === "variable-primary"
  );

  assert.equal(primary.description, "Primary action color");
  assert.deepEqual(primary.scopes, ["FRAME_FILL", "TEXT_FILL"]);
  assert.equal(primary.remote, false);
  assert.equal(primary.key, "variable-key-primary");
});

test("secret-like response metadata is excluded from normalized JSON", () => {
  const raw = readFixture("local-variables.minimal.json");
  raw.fileKey = "FILE_KEY_SENTINEL";
  raw.accessToken = "ACCESS_TOKEN_SENTINEL";
  raw.requestHeaders = { authorization: "HEADER_SENTINEL" };

  const output = serializeNormalizedVariables(
    normalizeLocalVariablesResponse(raw)
  );

  assert.equal(output.includes("FILE_KEY_SENTINEL"), false);
  assert.equal(output.includes("ACCESS_TOKEN_SENTINEL"), false);
  assert.equal(output.includes("HEADER_SENTINEL"), false);
});

test("API error messages do not reveal token or file-key values", () => {
  const raw = {
    status: 401,
    error: true,
    fileKey: "FILE_KEY_SENTINEL",
    accessToken: "ACCESS_TOKEN_SENTINEL"
  };

  assert.throws(
    () => normalizeLocalVariablesResponse(raw),
    (error) => {
      assert.equal(error.message.includes("FILE_KEY_SENTINEL"), false);
      assert.equal(error.message.includes("ACCESS_TOKEN_SENTINEL"), false);
      return true;
    }
  );
});

test("normalized JSON has two-space formatting and a final newline", () => {
  const serialized = serializeNormalizedVariables(normalizeFixture());

  assert.ok(serialized.endsWith("\n"));
  assert.equal(
    serialized,
    `${JSON.stringify(JSON.parse(serialized), null, 2)}\n`
  );
});

test("output containment rejects production token paths", () => {
  const candidateDirectory = path.join(
    pipelineRoot,
    ".generated",
    "figma"
  );
  const tokenDirectory = path.join(repositoryRoot, "packages", "tokens");

  assert.equal(
    validateArtifactsRoot(pipelineRoot, candidateDirectory),
    candidateDirectory
  );
  assert.throws(
    () => validateArtifactsRoot(pipelineRoot, tokenDirectory),
    /inside the project root/
  );
  assert.throws(
    () =>
      validateArtifactsRoot(
        pipelineRoot,
        path.join(tokenDirectory, "src", "pulse-light.css")
      ),
    /inside the project root/
  );
});

test("offline check is read-only against current production CSS", () => {
  const before = sha256(currentCss);
  const report = checkOfflineFixture();
  const after = sha256(currentCss);

  assert.equal(report.deterministic, true);
  assert.equal(before, after);
});
