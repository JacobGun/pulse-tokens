import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { CURRENT_CSS, PIPELINE_ROOT } from "../src/config.mjs";
import { normalizeLocalVariablesResponse } from "../src/figma/normalizer.mjs";
import { buildPulseColorModel } from "../src/figma/color-model.mjs";
import {
  buildFigmaWebCandidates,
  compareColorCss,
  createColorResolver,
  formatFigmaColor,
  PULSE_COLOR_COLLECTION_ID,
  PULSE_COLOR_MODES
} from "../src/figma/web-candidate.mjs";
import { OUTPUT_DIRECTORY, validateCandidateOutputDirectory } from "../src/figma/web-cli.mjs";

const currentCss = ":root { --schemes-primary: #ffffff; --current-only: #000000; }";
const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];

function fixture() {
  const modes = modeIds.map((modeId, index) => ({ modeId, name: `Mode ${index}` }));
  const collection = {
    id: PULSE_COLOR_COLLECTION_ID,
    key: "collection-key",
    name: "Synthetic color",
    defaultModeId: modeIds[0],
    modes,
    remote: false,
    hiddenFromPublishing: false
  };
  const variable = (id, name, valuesByMode) => ({
    id,
    key: `${id}-key`,
    name,
    variableCollectionId: collection.id,
    resolvedType: "COLOR",
    valuesByMode,
    description: "",
    scopes: ["ALL_SCOPES"],
    remote: false,
    hiddenFromPublishing: false
  });
  const base = variable("base", "Palette/Base", Object.fromEntries(modeIds.map((modeId, index) => [
    modeId, { r: index / 10, g: 0.5, b: 1, a: 1 }
  ])));
  const alias = variable("alias", "Schemes/Primary", Object.fromEntries(modeIds.map((modeId) => [
    modeId, { type: "VARIABLE_ALIAS", id: "base" }
  ])));
  const response = {
    status: 200,
    error: false,
    meta: {
      variableCollections: { [collection.id]: collection },
      variables: { base, alias }
    }
  };
  const validationConfiguration = {
    collections: [{ id: collection.id, modeIds: [...modeIds] }],
    theme: { collectionId: collection.id, lightModeId: modeIds[0], darkModeId: modeIds[3] }
  };
  return { response, validationConfiguration };
}

function crossCollectionFixture() {
  const data = fixture();
  const otherId = "other-collection";
  data.response.meta.variableCollections[otherId] = {
    id: otherId,
    key: "other-key",
    name: "Other",
    defaultModeId: "other-base",
    modes: [
      { modeId: "other-base", name: "Base" },
      { modeId: "other-alt", name: "Alternate" }
    ]
  };
  data.response.meta.variables.remote = {
    id: "remote",
    key: "remote-key",
    name: "Other/Color",
    variableCollectionId: otherId,
    resolvedType: "COLOR",
    valuesByMode: {
      "other-base": { r: 0, g: 0, b: 0, a: 1 },
      "other-alt": { r: 1, g: 1, b: 1, a: 1 }
    }
  };
  for (const id of modeIds) {
    data.response.meta.variables.alias.valuesByMode[id] = { type: "VARIABLE_ALIAS", id: "remote" };
  }
  data.validationConfiguration.collections.push({ id: otherId, modeIds: ["other-base", "other-alt"] });
  return data;
}

function normalizedResolver(response) {
  return createColorResolver(normalizeLocalVariablesResponse(response));
}

function colorModel(response, options = {}) {
  return buildPulseColorModel(normalizeLocalVariablesResponse(response), {
    requiredRoles: ["primary"],
    roleMappings: { primary: "alias" },
    ...options
  });
}

test("matches the pre-change CSS bytes for all six fixture modes", () => {
  const { response, validationConfiguration } = fixture();
  const { files } = buildFigmaWebCandidates(response, currentCss, { validationConfiguration });
  const baseline = JSON.parse(readFileSync(new URL("./fixtures/figma/web-candidate-baseline.json", import.meta.url), "utf8"));
  assert.deepEqual(files.map(({ file }) => file), baseline.map(({ file }) => file));
  for (const [index, file] of files.entries()) {
    assert.deepEqual(Buffer.from(file.css, "utf8"), Buffer.from(baseline[index].css, "utf8"));
  }
});

test("builds six explicit themes with float colors and role provenance", () => {
  const { response } = crossCollectionFixture();
  const alpha = 0.07999999821186066;
  response.meta.variables.remote.valuesByMode["other-alt"] = { r: 0.123456789, g: 0.5, b: 1, a: alpha };
  const modeMappingsByPulseMode = Object.fromEntries(modeIds.map((id) => [id, { "other-collection": "other-alt" }]));
  const model = colorModel(response, { modeMappingsByPulseMode });
  assert.deepEqual(model.themes.map(({ mode, contrast }) => [mode, contrast]), [
    ["light", "default"], ["light", "high"], ["light", "medium"],
    ["dark", "default"], ["dark", "high"], ["dark", "medium"]
  ]);
  for (const theme of model.themes) {
    assert.equal(theme.roles.primary, "alias");
    assert.deepEqual(theme.collectionModeSelections, {
      [PULSE_COLOR_COLLECTION_ID]: theme.modeId,
      "other-collection": "other-alt"
    });
    const color = theme.colors.find(({ variableId }) => variableId === "alias");
    assert.deepEqual(color.color, { r: 0.123456789, g: 0.5, b: 1, a: alpha });
    assert.deepEqual(color.aliasChain, ["alias", "remote"]);
    assert.deepEqual(color.provenance, [
      { variableId: "alias", collectionId: PULSE_COLOR_COLLECTION_ID, name: "Schemes/Primary", resolvedType: "COLOR", modeId: theme.modeId },
      { variableId: "remote", collectionId: "other-collection", name: "Other/Color", resolvedType: "COLOR", modeId: "other-alt" }
    ]);
  }
});

test("requires explicit, unambiguous semantic roles", () => {
  const { response } = fixture();
  assert.throws(() => buildPulseColorModel(normalizeLocalVariablesResponse(response)), /Explicit, unique required roles/);
  assert.throws(() => colorModel(response, { roleMappings: {} }), /Missing or ambiguous semantic role mapping for primary/);
  assert.throws(() => colorModel(response, { roleMappings: { primary: ["alias", "base"] } }), /Missing or ambiguous semantic role/);
  assert.throws(() => colorModel(response, { roleMappings: { primary: "missing" } }), /refers to missing color variable/);
  assert.throws(() => colorModel(response, { requiredRoles: ["primary", "primary"] }), /unique required roles/);
  assert.throws(() => colorModel(response, { roleMappings: { primary: "alias", extra: "base" } }), /Unexpected semantic role/);
});

test("rejects unsupported, conflicting, or missing mode selections", () => {
  const { response } = crossCollectionFixture();
  assert.throws(() => colorModel(response), /Explicit mode mapping required for collection other-collection/);
  assert.throws(() => colorModel(response, { modeMappingsByPulseMode: { unsupported: {} } }), /Invalid collection mode mappings/);
  assert.throws(() => colorModel(response, { modeMappingsByPulseMode: { [modeIds[0]]: { "other-collection": "missing" } } }), /Invalid mode mapping/);
  assert.throws(() => colorModel(response, { modeMappingsByPulseMode: { [modeIds[0]]: { [PULSE_COLOR_COLLECTION_ID]: modeIds[1] } } }), /Conflicting mode mapping/);
  const missingMode = fixture().response;
  missingMode.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].modes.pop();
  for (const variable of Object.values(missingMode.meta.variables)) delete variable.valuesByMode[modeIds[5]];
  assert.throws(() => colorModel(missingMode), /Configured color mode 60796:5 is missing/);
});

test("rejects invalid colors, cycles, missing targets, type mismatches and names in the shared model", () => {
  const cases = [
    [(response) => { response.meta.variables.base.valuesByMode[modeIds[0]].r = 1.1; }, /Invalid COLOR channel r/],
    [(response) => { response.meta.variables.base.valuesByMode[modeIds[0]] = { type: "VARIABLE_ALIAS", id: "alias" }; }, /Circular color alias/],
    [(response) => { response.meta.variables.alias.valuesByMode[modeIds[0]].id = "missing"; }, /Missing color alias target/],
    [(response) => { response.meta.variables.base.resolvedType = "FLOAT"; }, /Incompatible variable type FLOAT/],
    [(response) => { response.meta.variables.alias.name = "Palette-Base"; }, /Duplicate normalized CSS token names/]
  ];
  for (const [mutate, error] of cases) {
    const { response } = fixture();
    mutate(response);
    assert.throws(() => colorModel(response), error);
  }
});

test("shared model is deterministic under export reordering", () => {
  const { response } = crossCollectionFixture();
  const mappings = Object.fromEntries(modeIds.map((id) => [id, { "other-collection": "other-alt" }]));
  const reordered = structuredClone(response);
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  reordered.meta.variableCollections = Object.fromEntries(Object.entries(reordered.meta.variableCollections).reverse());
  for (const collection of Object.values(reordered.meta.variableCollections)) collection.modes.reverse();
  assert.deepEqual(colorModel(response, { modeMappingsByPulseMode: mappings }), colorModel(reordered, { modeMappingsByPulseMode: mappings }));
});

test("generates the six exact mode IDs and filenames with authored mode values", () => {
  const { response, validationConfiguration } = fixture();
  const { files, report } = buildFigmaWebCandidates(response, currentCss, { validationConfiguration });
  assert.deepEqual(files.map(({ modeId, file }) => [modeId, file]), [
    ["60796:0", "pulse-light-candidate.css"],
    ["60796:1", "pulse-light-high-contrast-candidate.css"],
    ["60796:2", "pulse-light-medium-contrast-candidate.css"],
    ["60796:3", "pulse-dark-candidate.css"],
    ["60796:4", "pulse-dark-high-contrast-candidate.css"],
    ["60796:5", "pulse-dark-medium-contrast-candidate.css"]
  ]);
  for (const [index, file] of files.entries()) {
    const expected = formatFigmaColor({ r: index / 10, g: 0.5, b: 1, a: 1 });
    assert.match(file.css, new RegExp(`--palette-base: ${expected};`));
    assert.match(file.css, new RegExp(`--schemes-primary: ${expected};`));
    assert.equal(file.declarations.length, 2);
  }
  assert.equal(report.validation.modeCombinationsChecked, 6);
});

test("renders deterministic CSS and ID-based alias diagnostics without changing input", () => {
  const { response, validationConfiguration } = fixture();
  const original = structuredClone(response);
  const first = buildFigmaWebCandidates(response, currentCss, { validationConfiguration });
  const reordered = structuredClone(response);
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  reordered.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].modes.reverse();
  for (const variable of Object.values(reordered.meta.variables)) {
    variable.valuesByMode = Object.fromEntries(Object.entries(variable.valuesByMode).reverse());
  }
  const second = buildFigmaWebCandidates(reordered, currentCss, { validationConfiguration });
  assert.deepEqual(first, second);
  assert.deepEqual(first.report.modes[0].aliases, [{
    name: "--schemes-primary",
    variableId: "alias",
    aliasChain: ["alias", "base"]
  }]);
  assert.deepEqual(response, original);
});

test("resolves aliases by variable ID rather than variable names", () => {
  const { response } = fixture();
  response.meta.variables.base.name = "Renamed";
  const resolved = normalizedResolver(response)("alias", modeIds[0]);
  assert.deepEqual(resolved.chain, ["alias", "base"]);
  assert.deepEqual(resolved.color, { r: 0, g: 0.5, b: 1, a: 1 });
});

test("requires explicit cross-collection mode mapping", () => {
  const { response, validationConfiguration } = crossCollectionFixture();
  assert.throws(
    () => buildFigmaWebCandidates(response, currentCss, { validationConfiguration }),
    /Explicit mode mapping required for collection other-collection.*alias.*remote/
  );
  const modeMappingsByPulseMode = Object.fromEntries(modeIds.map((id) => [
    id, { "other-collection": "other-alt" }
  ]));
  const result = buildFigmaWebCandidates(response, currentCss, {
    validationConfiguration,
    modeMappingsByPulseMode
  });
  assert.match(result.files[0].css, /--schemes-primary: #ffffff;/);
  assert.deepEqual(result.report.modes[0].aliases[0].aliasChain, ["alias", "remote"]);
});

test("rejects a missing alias target with its source ID and full chain", () => {
  const { response } = fixture();
  response.meta.variables.alias.valuesByMode[modeIds[0]].id = "missing";
  assert.throws(
    () => normalizedResolver(response)("alias", modeIds[0]),
    /Missing color alias target missing; source alias; alias chain: alias -> missing/
  );
});

test("rejects circular aliases with their source ID and full chain", () => {
  const { response } = fixture();
  response.meta.variables.base.valuesByMode[modeIds[0]] = { type: "VARIABLE_ALIAS", id: "alias" };
  assert.throws(
    () => normalizedResolver(response)("alias", modeIds[0]),
    /Circular color alias; source alias; alias chain: alias -> base -> alias/
  );
});

test("rejects missing authored mode values without fallback", () => {
  const { response } = fixture();
  delete response.meta.variables.base.valuesByMode[modeIds[0]];
  assert.throws(
    () => normalizedResolver(response)("alias", modeIds[0]),
    /Missing mode value 60796:0 for variable base; source alias; alias chain: alias -> base/
  );
});

test("rejects incompatible target variable types", () => {
  const { response } = fixture();
  response.meta.variables.base.resolvedType = "FLOAT";
  assert.throws(
    () => normalizedResolver(response)("alias", modeIds[0]),
    /Incompatible variable type FLOAT; source alias; alias chain: alias -> base/
  );
});

test("rounds normalized RGB channels to the nearest byte and validates range", () => {
  assert.equal(formatFigmaColor({ r: 0.1, g: 0.5, b: 1, a: 1 }), "#1a80ff");
  assert.equal(formatFigmaColor({ r: 0, g: 0, b: 0 }), "#000000");
  assert.throws(() => formatFigmaColor({ r: NaN, g: 0, b: 0, a: 1 }), /Invalid COLOR channel r/);
  assert.throws(() => formatFigmaColor({ r: 0, g: 0, b: 1.01, a: 1 }), /Invalid COLOR channel b/);
});

test("preserves the original decimal alpha without byte quantization", () => {
  assert.equal(
    formatFigmaColor({ r: 0.1, g: 0.5, b: 1, a: 0.07999999821186066 }),
    "rgba(26, 128, 255, 0.07999999821186066)"
  );
  assert.equal(formatFigmaColor({ r: 1, g: 0, b: 0, a: 0 }), "rgba(255, 0, 0, 0)");
  assert.throws(() => formatFigmaColor({ r: 0, g: 0, b: 0, a: -0.1 }), /Invalid COLOR channel a/);
});

test("rejects CSS name collisions before producing candidates", () => {
  const { response, validationConfiguration } = fixture();
  response.meta.variables.alias.name = "Palette-Base";
  assert.throws(
    () => buildFigmaWebCandidates(response, currentCss, { validationConfiguration }),
    /Duplicate normalized CSS token names/
  );
});

test("restricts output to the fixed ignored candidate directory", () => {
  assert.throws(
    () => validateCandidateOutputDirectory(path.join(PIPELINE_ROOT, "src")),
    /fixed .*directory/
  );
  assert.throws(
    () => validateCandidateOutputDirectory(path.resolve(PIPELINE_ROOT, "..", "..", "packages", "tokens")),
    /fixed .*directory/
  );
  const paths = validateCandidateOutputDirectory();
  assert.equal(paths.length, 7);
  assert.ok(paths.every((file) => path.dirname(file) === OUTPUT_DIRECTORY));
  assert.equal(path.basename(paths.at(-1)), "report.json");
});

test("building candidates leaves production CSS unchanged", () => {
  const before = createHash("sha256").update(readFileSync(CURRENT_CSS)).digest("hex");
  const { response, validationConfiguration } = fixture();
  buildFigmaWebCandidates(response, readFileSync(CURRENT_CSS, "utf8"), { validationConfiguration });
  const after = createHash("sha256").update(readFileSync(CURRENT_CSS)).digest("hex");
  assert.equal(after, before);
});

test("reports exact text and semantic color differences and unmatched names", () => {
  const candidate = ":root { --same: #ffffff; --equal-color: #ffffff; --different: rgba(0, 0, 0, 0.5); --candidate: #000000; }";
  const current = ":root { --same: #ffffff; --equal-color: rgb(255, 255, 255); --different: rgba(0, 0, 0, 0.6); --current: #000000; }";
  const comparison = compareColorCss(candidate, current);
  assert.deepEqual(comparison.sharedNames, ["--different", "--equal-color", "--same"]);
  assert.deepEqual(comparison.textualMatchingNames, ["--same"]);
  assert.deepEqual(comparison.semanticMatchingNames, ["--equal-color", "--same"]);
  assert.deepEqual(comparison.textualDifferingNames, ["--different", "--equal-color"]);
  assert.deepEqual(comparison.semanticDifferingNames, ["--different"]);
  assert.deepEqual(comparison.candidateOnlyNames, ["--candidate"]);
  assert.deepEqual(comparison.currentOnlyNames, ["--current"]);
});

test("rejects unsupported comparison colors and duplicate CSS declarations", () => {
  assert.throws(
    () => compareColorCss(":root { --a: #ffffff; }", ":root { --a: var(--other); }"),
    /Unsupported CSS color/
  );
  assert.throws(
    () => compareColorCss(":root { --a: #ffffff; --a: #000000; }", ":root {}"),
    /Duplicate CSS declaration/
  );
});

test("mode constants contain no inferred names or duplicate IDs", () => {
  assert.deepEqual(PULSE_COLOR_MODES.map(({ id }) => id), modeIds);
  assert.equal(new Set(PULSE_COLOR_MODES.map(({ file }) => file)).size, 6);
});
