import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { buildIosCandidates } from "../src/figma/ios-candidate.mjs";
import { validateIosOutputPaths, writeIosCandidates } from "../src/figma/ios-cli.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];
const swiftThemes = ["light", "lightMediumContrast", "lightHighContrast", "dark", "darkMediumContrast", "darkHighContrast"];
const uiKitReferences = /\b(?:UIKit|UIColor|uiColor)\b/;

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
    [id, { r: index / 10, g: 0.12345678901234568, b: 1, a: 0.07999999821186066 }]
  )));
  const alias = variable("alias", "Schemes/Primary", Object.fromEntries(modeIds.map((id) =>
    [id, { type: "VARIABLE_ALIAS", id: "base" }]
  )));
  const transparent = variable("transparent", "Effects/Transparent", Object.fromEntries(modeIds.map((id) =>
    [id, { r: 1, g: 0, b: 0, a: 0 }]
  )));
  return {
    response: {
      status: 200,
      error: false,
      meta: {
        variableCollections: { [collection.id]: collection },
        variables: { base, alias, transparent }
      }
    },
    validationConfiguration: {
      collections: [{ id: collection.id, modeIds: [...modeIds] }],
      theme: { collectionId: collection.id, lightModeId: modeIds[0], darkModeId: modeIds[3] }
    }
  };
}

function build(response, validationConfiguration, options = {}) {
  return buildIosCandidates(response, { validationConfiguration, ...options });
}

function removeCandidateTree(root) {
  const output = path.join(root, ".generated", "figma", "ios");
  for (const file of ["PulseColors.generated.swift", "report.json"]) {
    const filePath = path.join(output, file);
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  }
  for (const directory of [output, path.join(root, ".generated", "figma"), path.join(root, ".generated"), root]) {
    if (fs.existsSync(directory)) fs.rmdirSync(directory);
  }
}

test("emits six distinct themes and an exhaustive theme/token lookup", () => {
  const { response, validationConfiguration } = fixture();
  const result = build(response, validationConfiguration);
  const swift = result.files[0].swift;
  assert.equal(result.files[0].file, "PulseColors.generated.swift");
  assert.deepEqual(result.report.modes.map(({ swiftTheme }) => swiftTheme), swiftThemes);
  assert.deepEqual(result.report.modes.map(({ modeId }) => modeId), [
    modeIds[0], modeIds[2], modeIds[1], modeIds[3], modeIds[5], modeIds[4]
  ]);
  const themes = swift.match(/public enum PulseColorTheme: CaseIterable \{\n([\s\S]*?)\n\}/)[1];
  assert.deepEqual([...themes.matchAll(/^  case (\w+)$/gm)].map((match) => match[1]), swiftThemes);
  const cases = [...swift.matchAll(/^    case \.(\w+):\n      switch theme \{\n((?:[^\n]*\n){6})      \}/gm)];
  const expectedTokens = result.report.modes[0].colors.map(({ swiftIdentifier }) => swiftIdentifier);
  assert.deepEqual(cases.map((match) => match[1]), expectedTokens);
  for (const [, token, body] of cases) {
    const values = [...body.matchAll(/^      case \.(\w+): return PulseRGBA\(red: ([^,]+), green: ([^,]+), blue: ([^,]+), alpha: ([^)]+)\)$/gm)];
    assert.deepEqual(values.map((match) => match[1]), swiftThemes);
    for (const [index, match] of values.entries()) {
      const color = result.report.modes[index].colors.find(({ swiftIdentifier }) => swiftIdentifier === token).resolvedColor;
      assert.deepEqual(match.slice(2).map(Number), [color.r, color.g, color.b, color.a]);
    }
  }
  assert.doesNotMatch(swift, /default:|fatalError|VariableCollectionId|aliasChain/);
});

test("preserves float precision and alpha with independent SwiftUI and UIKit conveniences", () => {
  const { response, validationConfiguration } = fixture();
  const swift = build(response, validationConfiguration).files[0].swift;
  assert.match(swift, /green: 0\.12345678901234568, blue: 1, alpha: 0\.07999999821186066/);
  assert.match(swift, /red: 1, green: 0, blue: 0, alpha: 0/);
  const swiftUi = swift.match(/#if canImport\(SwiftUI\)\nextension PulseRGBA \{([\s\S]*?)\n\}\n#endif/)[1];
  const uiKit = swift.match(/#if canImport\(UIKit\)\nextension PulseRGBA \{([\s\S]*?)\n\}\n#endif/)[1];
  assert.match(swiftUi, /SwiftUI\.Color\(\.sRGB, red: red, green: green, blue: blue, opacity: alpha\)/);
  assert.doesNotMatch(swiftUi, uiKitReferences);
  assert.match(uiKit, /UIKit\.UIColor\(red: CGFloat\(red\), green: CGFloat\(green\), blue: CGFloat\(blue\), alpha: CGFloat\(alpha\)\)/);
});

test("SwiftUI independence check detects UIKit type and API references", () => {
  const { response, validationConfiguration } = fixture();
  const swift = build(response, validationConfiguration).files[0].swift;
  const swiftUi = swift.match(/#if canImport\(SwiftUI\)\nextension PulseRGBA \{([\s\S]*?)\n\}\n#endif/)[1];
  for (const reference of ["UIKit.UIColor()", "UIColor()", "SwiftUI.Color(uiColor: color)"]) {
    const dependent = swiftUi.replace("SwiftUI.Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha)", reference);
    assert.notEqual(dependent, swiftUi);
    assert.throws(() => assert.doesNotMatch(dependent, uiKitReferences), assert.AssertionError);
  }
});

test("treats a literal without alpha as opaque without quantizing its RGB", () => {
  const { response, validationConfiguration } = fixture();
  delete response.meta.variables.base.valuesByMode[modeIds[0]].a;
  const result = build(response, validationConfiguration);
  const color = result.report.modes[0].colors.find(({ swiftIdentifier }) => swiftIdentifier === "paletteBase");
  assert.equal(color.resolvedColor.a, 1);
  assert.match(result.files[0].swift, /case \.light: return PulseRGBA\(red: 0, green: 0\.12345678901234568, blue: 1, alpha: 1\)/);
});

test("generates deterministic Swift and reports from reordered input", () => {
  const { response, validationConfiguration } = fixture();
  const reordered = structuredClone(response);
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  reordered.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].modes.reverse();
  assert.deepEqual(build(response, validationConfiguration), build(reordered, validationConfiguration));
});

test("emits explicitly mapped semantic roles with original source and alias provenance", () => {
  const { response, validationConfiguration } = fixture();
  const result = build(response, validationConfiguration, {
    requiredRoles: ["primary"],
    roleMappings: { primary: "alias" }
  });
  const theme = result.report.modes[0];
  const role = theme.colors.find(({ swiftIdentifier }) => swiftIdentifier === "primary");
  assert.equal(role.role, "primary");
  assert.equal(role.variableId, "alias");
  assert.equal(role.collectionId, PULSE_COLOR_COLLECTION_ID);
  assert.equal(role.sourceName, "Schemes/Primary");
  assert.equal(role.selectedModeId, modeIds[0]);
  assert.deepEqual(role.aliasChain, ["alias", "base"]);
  assert.deepEqual(role.provenance.map(({ variableId, modeId }) => [variableId, modeId]), [
    ["alias", modeIds[0]], ["base", modeIds[0]]
  ]);
  assert.deepEqual(role.resolvedColor, { r: 0, g: 0.12345678901234568, b: 1, a: 0.07999999821186066 });
  assert.match(result.files[0].swift, /^  case primary$/m);
  assert.match(result.files[0].swift, /^    case \.primary:$/m);
  assert.equal(theme.collectionModeSelections[PULSE_COLOR_COLLECTION_ID], modeIds[0]);
});

test("requires explicit cross-collection mode mappings and reports alias hops", () => {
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
  for (const id of modeIds) response.meta.variables.alias.valuesByMode[id] = { type: "VARIABLE_ALIAS", id: "remote" };
  validationConfiguration.collections.push({ id: "other", modeIds: ["other-mode"] });
  assert.throws(() => build(response, validationConfiguration), /Explicit mode mapping required/);
  const modeMappingsByPulseMode = Object.fromEntries(modeIds.map((id) => [id, { other: "other-mode" }]));
  const result = build(response, validationConfiguration, { modeMappingsByPulseMode });
  const token = result.report.modes[0].colors.find(({ swiftIdentifier }) => swiftIdentifier === "schemesPrimary");
  assert.deepEqual(token.aliasChain, ["alias", "remote"]);
  assert.equal(token.provenance[1].collectionId, "other");
  assert.equal(token.provenance[1].modeId, "other-mode");
  assert.deepEqual(token.resolvedColor, { r: 0.1, g: 0.2, b: 0.3, a: 0.5 });
});

test("rejects missing and ambiguous role mappings", () => {
  const { response, validationConfiguration } = fixture();
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"] }), /Missing or ambiguous semantic role/);
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"], roleMappings: { primary: ["base", "alias"] } }), /Missing or ambiguous semantic role/);
  assert.throws(() => build(response, validationConfiguration, { requiredRoles: ["primary"], roleMappings: { primary: "missing" } }), /missing color variable/);
  assert.throws(() => build(response, validationConfiguration, { roleMappings: { primary: "alias" } }), /Unexpected semantic role/);
});

test("rejects invalid identifiers, Swift keywords, and case or role collisions", () => {
  for (const name of ["123", "class", "!!!", "allCases"]) {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.base.name = name;
    assert.throws(() => build(response, validationConfiguration), /[Ii]nvalid.*(?:Swift|CSS).*(?:name|identifier)/);
  }
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.base.name = "FooURL";
    response.meta.variables.alias.name = "foo/Url";
    assert.throws(() => build(response, validationConfiguration), /Duplicate Swift identifier/);
  }
  {
    const { response, validationConfiguration } = fixture();
    assert.throws(() => build(response, validationConfiguration, {
      requiredRoles: ["paletteBase"], roleMappings: { paletteBase: "alias" }
    }), /Duplicate Swift identifier/);
  }
  {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.alias.name = "palette/base";
    assert.throws(() => build(response, validationConfiguration), /Duplicate normalized CSS token names/);
  }
});

test("rejects invalid color values before producing Swift", () => {
  for (const value of [-0.01, 1.01, NaN, Infinity]) {
    const { response, validationConfiguration } = fixture();
    response.meta.variables.base.valuesByMode[modeIds[0]].a = value;
    assert.throws(() => build(response, validationConfiguration), /Invalid COLOR channel a/);
  }
});

test("writes only fixed candidates and refuses existing output without modification", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ios-candidate-"));
  try {
    const { response, validationConfiguration } = fixture();
    const result = build(response, validationConfiguration);
    const paths = validateIosOutputPaths(root);
    assert.equal(paths.length, 2);
    writeIosCandidates(result, root);
    const before = paths.map((file) => fs.readFileSync(file, "utf8"));
    assert.throws(() => writeIosCandidates(result, root), /already exists/);
    assert.deepEqual(paths.map((file) => fs.readFileSync(file, "utf8")), before);
    assert.deepEqual(JSON.parse(before[1]), result.report);
    assert.throws(() => writeIosCandidates({
      ...result, files: [{ ...result.files[0], file: ".." }]
    }, root), /Invalid iOS candidate output/);
  } finally {
    removeCandidateTree(root);
  }
});

test("preflights every output before creating any files", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ios-existing-"));
  try {
    const output = path.join(root, ".generated", "figma", "ios");
    fs.mkdirSync(output, { recursive: true });
    const report = path.join(output, "report.json");
    fs.writeFileSync(report, "existing");
    const { response, validationConfiguration } = fixture();
    assert.throws(() => writeIosCandidates(build(response, validationConfiguration), root), /already exists/);
    assert.equal(fs.readFileSync(report, "utf8"), "existing");
    assert.deepEqual(fs.readdirSync(output), ["report.json"]);
  } finally {
    removeCandidateTree(root);
  }
});

test("rejects symlinked candidate ancestors before writing", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-ios-link-"));
  const generated = path.join(root, ".generated");
  const target = path.join(root, "target");
  const link = path.join(generated, "figma");
  try {
    fs.mkdirSync(generated);
    fs.mkdirSync(target);
    fs.symlinkSync(target, link, "junction");
    assert.throws(() => validateIosOutputPaths(root), /must not contain links/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    if (fs.existsSync(link)) fs.unlinkSync(link);
    if (fs.existsSync(target)) fs.rmdirSync(target);
    if (fs.existsSync(generated)) fs.rmdirSync(generated);
    fs.rmdirSync(root);
  }
});
