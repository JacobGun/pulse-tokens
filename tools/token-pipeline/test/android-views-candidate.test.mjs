import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import {
  ANDROID_VIEW_FILES,
  buildAndroidViewsCandidates,
  formatAndroidColor
} from "../src/figma/android-views-candidate.mjs";
import {
  validateAndroidViewsOutputPaths,
  writeAndroidViewsCandidates
} from "../src/figma/android-views-cli.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];

function fixture() {
  const collection = {
    id: PULSE_COLOR_COLLECTION_ID,
    key: "collection-key",
    name: "Synthetic color",
    defaultModeId: modeIds[0],
    modes: modeIds.map((modeId, index) => ({ modeId, name: `Mode ${index}` }))
  };
  const variable = (id, name, valuesByMode) => ({
    id,
    key: `${id}-key`,
    name,
    variableCollectionId: collection.id,
    resolvedType: "COLOR",
    valuesByMode
  });
  const base = variable("base", "Palette/Base", Object.fromEntries(modeIds.map((id, index) =>
    [id, { r: index / 10, g: 0.5, b: 1, a: 0.07999999821186066 }]
  )));
  const alias = variable("alias", "Schemes/Primary", Object.fromEntries(modeIds.map((id) =>
    [id, { type: "VARIABLE_ALIAS", id: "base" }]
  )));
  const transparent = variable("transparent", "Effects/Transparent", Object.fromEntries(modeIds.map((id) =>
    [id, { r: 1, g: 0, b: 0, a: 0 }]
  )));
  const response = {
    status: 200,
    error: false,
    meta: {
      variableCollections: { [collection.id]: collection },
      variables: { base, alias, transparent }
    }
  };
  const validationConfiguration = {
    collections: [{ id: collection.id, modeIds: [...modeIds] }],
    theme: { collectionId: collection.id, lightModeId: modeIds[0], darkModeId: modeIds[3] }
  };
  return { response, validationConfiguration };
}

function build(response, validationConfiguration, options = {}) {
  return buildAndroidViewsCandidates(response, { validationConfiguration, ...options });
}

function removeCandidateTree(root) {
  const output = path.join(root, ".generated", "figma", "android-views");
  for (const { directory, file } of ANDROID_VIEW_FILES) {
    const filePath = path.join(output, directory, file);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
  const report = path.join(output, "report.json");
  if (fs.existsSync(report)) fs.unlinkSync(report);
  for (const directory of [
    path.join(output, "values"),
    path.join(output, "values-night"),
    output,
    path.join(root, ".generated", "figma"),
    path.join(root, ".generated"),
    root
  ]) {
    if (fs.existsSync(directory)) fs.rmdirSync(directory);
  }
}

test("emits six deterministic Android XML files with explicit day and contrast names", () => {
  const { response, validationConfiguration } = fixture();
  const result = build(response, validationConfiguration);
  assert.deepEqual(result.files.map(({ directory, file }) => [directory, file]), [
    ["values", "colors.generated.xml"],
    ["values", "colors.mc.generated.xml"],
    ["values", "colors.hc.generated.xml"],
    ["values-night", "colors.generated.xml"],
    ["values-night", "colors.mc.generated.xml"],
    ["values-night", "colors.hc.generated.xml"]
  ]);
  assert.deepEqual(result.report.modes.map(({ modeId }) => modeId), [
    modeIds[0], modeIds[2], modeIds[1], modeIds[3], modeIds[5], modeIds[4]
  ]);
  for (const [index, file] of result.files.entries()) {
    const prefix = ANDROID_VIEW_FILES[index].prefix;
    assert.match(file.xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>\n<resources>\n/);
    assert.match(file.xml, /\n<\/resources>\n$/);
    const declarations = [...file.xml.matchAll(/  <color name="([a-z][a-z0-9_]*)">(#(?:[0-9A-F]{8}))<\/color>/g)];
    assert.equal(declarations.length, 3);
    assert.deepEqual(declarations.map((match) => match[1]), [
      `${prefix}effects_transparent`, `${prefix}palette_base`, `${prefix}schemes_primary`
    ]);
    assert.equal(declarations[0][2], "#00FF0000");
    assert.equal(result.report.modes[index].resources.length, 3);
  }
  assert.match(result.files[0].xml, /name="palette_base">#140080FF/);
  assert.match(result.files[1].xml, /name="mc_palette_base">#143380FF/);

  const reordered = structuredClone(response);
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  reordered.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].modes.reverse();
  assert.deepEqual(result, build(reordered, validationConfiguration));
});

test("converts validated float channels to uppercase ARGB without fallback", () => {
  assert.equal(formatAndroidColor({ r: 0.1, g: 0.5, b: 1, a: 0.07999999821186066 }), "#141A80FF");
  assert.equal(formatAndroidColor({ r: 1, g: 0, b: 0 }), "#FFFF0000");
  assert.equal(formatAndroidColor({ r: 1, g: 0, b: 0, a: 0 }), "#00FF0000");
  assert.equal(formatAndroidColor({ r: 0, g: 0, b: 0, a: 0.5 }), "#80000000");
  for (const value of [
    { r: -0.01, g: 0, b: 0, a: 1 },
    { r: 0, g: 0, b: 0, a: 1.01 },
    { r: NaN, g: 0, b: 0, a: 1 },
    { r: 0, g: Infinity, b: 0, a: 1 }
  ]) {
    assert.throws(() => formatAndroidColor(value), /Invalid COLOR channel/);
  }
});

test("records role mappings and full alias provenance without embedding metadata in XML", () => {
  const { response, validationConfiguration } = fixture();
  const result = build(response, validationConfiguration, {
    requiredRoles: ["primary"],
    roleMappings: { primary: "alias" }
  });
  const theme = result.report.modes[0];
  const token = theme.resources.find(({ resourceName }) => resourceName === "schemes_primary");
  const role = theme.resources.find(({ resourceName }) => resourceName === "ascom_primary");
  assert.equal(role.role, "primary");
  assert.equal(role.value, token.value);
  assert.equal(role.variableId, "alias");
  assert.equal(role.collectionId, PULSE_COLOR_COLLECTION_ID);
  assert.equal(role.sourceName, "Schemes/Primary");
  assert.equal(role.selectedModeId, modeIds[0]);
  assert.deepEqual(role.aliasChain, ["alias", "base"]);
  assert.deepEqual(role.resolvedColor, { r: 0, g: 0.5, b: 1, a: 0.07999999821186066 });
  assert.deepEqual(role.provenance.map(({ variableId, modeId }) => [variableId, modeId]), [
    ["alias", modeIds[0]], ["base", modeIds[0]]
  ]);
  assert.equal(theme.collectionModeSelections[PULSE_COLOR_COLLECTION_ID], modeIds[0]);
  assert.doesNotMatch(result.files[0].xml, /VariableCollectionId|aliasChain|variableId/);
});

test("requires explicit cross-collection modes and preserves their alias provenance", () => {
  const { response, validationConfiguration } = fixture();
  response.meta.variableCollections.other = {
    id: "other",
    key: "other-key",
    name: "Other",
    defaultModeId: "other-mode",
    modes: [{ modeId: "other-mode", name: "Other mode" }]
  };
  response.meta.variables.remote = {
    id: "remote",
    key: "remote-key",
    name: "Other/Color",
    variableCollectionId: "other",
    resolvedType: "COLOR",
    valuesByMode: { "other-mode": { r: 0.1, g: 0.2, b: 0.3, a: 0.5 } }
  };
  for (const id of modeIds) {
    response.meta.variables.alias.valuesByMode[id] = { type: "VARIABLE_ALIAS", id: "remote" };
  }
  validationConfiguration.collections.push({ id: "other", modeIds: ["other-mode"] });
  assert.throws(() => build(response, validationConfiguration), /Explicit mode mapping required/);
  const modeMappingsByPulseMode = Object.fromEntries(modeIds.map((id) => [id, { other: "other-mode" }]));
  const result = build(response, validationConfiguration, { modeMappingsByPulseMode });
  const theme = result.report.modes[0];
  const token = theme.resources.find(({ resourceName }) => resourceName === "schemes_primary");
  assert.equal(token.value, "#801A334D");
  assert.deepEqual(token.aliasChain, ["alias", "remote"]);
  assert.equal(token.provenance[1].collectionId, "other");
  assert.equal(token.provenance[1].modeId, "other-mode");
  assert.equal(theme.collectionModeSelections.other, "other-mode");
});

test("rejects missing and ambiguous semantic role mappings", () => {
  const { response, validationConfiguration } = fixture();
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"] }), /Missing or ambiguous semantic role/);
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"], roleMappings: { primary: ["base", "alias"] } }), /Missing or ambiguous semantic role/);
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"], roleMappings: { primary: "missing" } }), /missing color variable/);
  assert.throws(() => build(response, validationConfiguration, { roleMappings: { primary: "alias" } }), /Unexpected semantic role/);
});

test("rejects invalid names, normalized duplicates, role collisions, and contrast collisions", () => {
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.base.name = "123";
    assert.throws(() => build(response, validationConfiguration), /Invalid Android resource name/);
  }
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.alias.name = "palette/base";
    assert.throws(() => build(response, validationConfiguration), /Duplicate normalized CSS token names/);
  }
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.alias.name = "Ascom/Primary";
    assert.throws(() => build(response, validationConfiguration, {
      requiredRoles: ["primary"], roleMappings: { primary: "alias" }
    }), /Duplicate Android resource name ascom_primary/);
  }
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.alias.name = "MC/Palette/Base";
    assert.throws(() => build(response, validationConfiguration), /Duplicate Android resource name mc_palette_base/);
  }
});

test("rejects invalid color values before producing candidates", () => {
  const { response, validationConfiguration } = fixture();
  response.meta.variables.base.valuesByMode[modeIds[0]].a = -0.01;
  assert.throws(() => build(response, validationConfiguration), /Invalid COLOR channel a/);
});

test("writes only fixed candidates and refuses existing output without modification", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-android-candidate-"));
  try {
    const { response, validationConfiguration } = fixture();
    const result = build(response, validationConfiguration);
    const paths = validateAndroidViewsOutputPaths(root);
    assert.equal(paths.length, 7);
    writeAndroidViewsCandidates(result, root);
    const before = paths.map((file) => fs.readFileSync(file, "utf8"));
    assert.throws(() => writeAndroidViewsCandidates(result, root), /already exists/);
    assert.deepEqual(paths.map((file) => fs.readFileSync(file, "utf8")), before);
    assert.deepEqual(JSON.parse(before.at(-1)), result.report);
    assert.throws(() => writeAndroidViewsCandidates({
      ...result,
      files: [{ ...result.files[0], file: ".." }, ...result.files.slice(1)]
    }, root), /Invalid Android candidate file list/);
  } finally {
    removeCandidateTree(root);
  }
});

test("preflights every output before creating any files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-android-existing-"));
  try {
    const output = path.join(root, ".generated", "figma", "android-views");
    fs.mkdirSync(output, { recursive: true });
    const report = path.join(output, "report.json");
    fs.writeFileSync(report, "existing");
    const { response, validationConfiguration } = fixture();
    assert.throws(() => writeAndroidViewsCandidates(build(response, validationConfiguration), root), /already exists/);
    assert.equal(fs.readFileSync(report, "utf8"), "existing");
    assert.deepEqual(fs.readdirSync(output), ["report.json"]);
  } finally {
    removeCandidateTree(root);
  }
});

test("rejects symlinked candidate ancestors before writing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-android-link-"));
  const generated = path.join(root, ".generated");
  const target = path.join(root, "target");
  const link = path.join(generated, "figma");
  try {
    fs.mkdirSync(generated);
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, "junction");
    assert.throws(() => validateAndroidViewsOutputPaths(root), /must not contain links/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    if (fs.existsSync(link)) fs.unlinkSync(link);
    if (fs.existsSync(target)) fs.rmdirSync(target);
    if (fs.existsSync(generated)) fs.rmdirSync(generated);
    fs.rmdirSync(root);
  }
});
