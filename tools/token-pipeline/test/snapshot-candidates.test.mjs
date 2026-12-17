import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { CURRENT_CSS, CURRENT_SHAPE_CSS, CURRENT_TYPOGRAPHY_CSS, REPOSITORY_ROOT } from "../src/config.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "../src/figma/normalizer.mjs";
import { buildPulseColorModel, PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { buildFigmaWebCandidates } from "../src/figma/web-candidate.mjs";
import { buildAndroidViewsCandidates } from "../src/figma/android-views-candidate.mjs";
import { buildIosCandidates } from "../src/figma/ios-candidate.mjs";
import { syntheticFixture, verifySyntheticBundle } from "../src/figma/synthetic-artifacts.mjs";
import { PULSE_SHAPE_COLLECTION_ID, PULSE_SHAPE_MODE_ID } from "../src/figma/shape-model.mjs";
import {
  buildSnapshotCandidates,
  generateSnapshotCandidates,
  validateCandidatePaths
} from "../src/figma/snapshot-candidates.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];
const configuration = {
  modeMappingsByPulseMode: {},
  requiredRoles: [],
  roleMappings: {},
  validationConfiguration: {
    collections: [{ id: PULSE_COLOR_COLLECTION_ID, modeIds }],
    theme: { collectionId: PULSE_COLOR_COLLECTION_ID, lightModeId: modeIds[0], darkModeId: modeIds[3] }
  }
};
const css = fs.readFileSync(CURRENT_CSS, "utf8");

function bytesOf(snapshot) {
  return Buffer.from(serializeNormalizedVariables(snapshot), "utf8");
}

function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function build(snapshot, options = configuration) {
  const bytes = bytesOf(snapshot);
  return buildSnapshotCandidates(bytes, digest(bytes), options, css);
}

function typographyFixture() {
  const response = syntheticFixture();
  const typescaleId = "VariableCollectionId:55064:15508";
  const fontId = "VariableCollectionId:55064:15502";
  response.meta.variableCollections[typescaleId] = {
    id: typescaleId, key: "synthetic-typescale-key", name: "Synthetic typescale",
    defaultModeId: "55064:2", modes: [{ modeId: "55064:2", name: "Synthetic baseline" }]
  };
  response.meta.variableCollections[fontId] = {
    id: fontId, key: "synthetic-font-key", name: "Synthetic font",
    defaultModeId: "55064:0", modes: [{ modeId: "55064:0", name: "Synthetic baseline" }]
  };
  response.meta.variables["synthetic-font-family"] = {
    id: "synthetic-font-family", key: "synthetic-font-family-key", name: "Synthetic family",
    variableCollectionId: fontId, resolvedType: "STRING", valuesByMode: { "55064:0": "Inter" }
  };
  for (const [id, property, type, value] of [
    ["font", "Font", "STRING", { type: "VARIABLE_ALIAS", id: "synthetic-font-family" }],
    ["weight", "Weight", "STRING", "Regular"],
    ["size", "Size", "FLOAT", 13],
    ["tracking", "Tracking", "FLOAT", -0.5],
    ["line-height", "Line Height", "FLOAT", 19],
    ["emphasized", "Weight-emphasized", "STRING", "SemiBold"]
  ]) {
    const variableId = `synthetic-type-${id}`;
    response.meta.variables[variableId] = {
      id: variableId, key: `${variableId}-key`, name: `Static/Synthetic Role/${property}`,
      variableCollectionId: typescaleId, resolvedType: type, valuesByMode: { "55064:2": value }
    };
  }
  const options = structuredClone(configuration);
  options.includeWebTypography = true;
  options.validationConfiguration.collections.push(
    { id: typescaleId, modeIds: ["55064:2"] },
    { id: fontId, modeIds: ["55064:0"] }
  );
  return { response, options };
}

function shapeFixture(withTypography = false) {
  const { response, options } = withTypography
    ? typographyFixture()
    : { response: syntheticFixture(), options: structuredClone(configuration) };
  response.meta.variableCollections[PULSE_SHAPE_COLLECTION_ID] = {
    id: PULSE_SHAPE_COLLECTION_ID, key: "synthetic-shape-key", name: "Synthetic shape",
    defaultModeId: PULSE_SHAPE_MODE_ID, modes: [{ modeId: PULSE_SHAPE_MODE_ID, name: "Synthetic baseline" }]
  };
  for (const [id, name, value] of [
    ["synthetic-radius", "Corner/Synthetic small", 7],
    ["synthetic-radius-alias", "Corner/Synthetic alias", { type: "VARIABLE_ALIAS", id: "synthetic-radius" }]
  ]) {
    response.meta.variables[id] = {
      id, key: `${id}-key`, name, variableCollectionId: PULSE_SHAPE_COLLECTION_ID,
      resolvedType: "FLOAT", valuesByMode: { [PULSE_SHAPE_MODE_ID]: value }
    };
  }
  options.includeWebShape = true;
  options.validationConfiguration.collections.push({ id: PULSE_SHAPE_COLLECTION_ID, modeIds: [PULSE_SHAPE_MODE_ID] });
  return { response, options };
}

function temp(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pulse-snapshot-candidates-"));
  const files = [];
  const dirs = [];
  t.after(() => {
    for (const file of files.reverse()) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const directory of dirs.reverse()) if (fs.existsSync(directory)) fs.rmdirSync(directory);
    fs.rmdirSync(root);
  });
  return {
    root,
    file(name, contents) {
      const file = path.join(root, name);
      fs.writeFileSync(file, contents);
      files.push(file);
      return file;
    },
    trackOutput(name, bundle) {
      const output = path.join(root, name);
      dirs.push(output, ...validateCandidatePaths(bundle.files).map((parts) => path.join(output, ...parts)));
      for (const [parts] of bundle.files) files.push(path.join(output, ...parts));
      return output;
    }
  };
}

test("generates deterministic, consistent six-theme candidates matching raw commands", () => {
  const response = syntheticFixture();
  const normalized = normalizeLocalVariablesResponse(response);
  const bundle = build(normalized);
  assert.deepEqual(bundle, build(normalized));
  assert.equal(bundle.files.length, 16);
  const files = new Map(bundle.files.map(([parts, content]) => [parts.join("/"), content]));
  const model = buildPulseColorModel(normalized, configuration);
  verifySyntheticBundle({ model, files: new Map([...files].filter(([name]) => !name.endsWith("report.json"))) });
  const web = buildFigmaWebCandidates(response, css, configuration);
  const android = buildAndroidViewsCandidates(response, configuration);
  const ios = buildIosCandidates(response, configuration);
  for (const { file, css: content } of web.files) assert.equal(files.get(`web/${file}`), content);
  for (const { directory, file, xml } of android.files) assert.equal(files.get(`android/${directory}/${file}`), xml);
  assert.equal(files.get(`ios/${ios.files[0].file}`), ios.files[0].swift);
  for (const [platform, result] of [["web", web], ["android", android], ["ios", ios]]) {
    assert.deepEqual(JSON.parse(files.get(`${platform}/report.json`)), result.report);
  }
  assert.match(files.get("ios/PulseColors.generated.swift"), /alpha: 0\.07999999821186066/);
});

test("rejects checksum mismatch before parsing or generating", () => {
  const bytes = bytesOf(normalizeLocalVariablesResponse(syntheticFixture()));
  assert.throws(() => buildSnapshotCandidates(bytes, "0".repeat(64), configuration, css), /checksum mismatch/);
  assert.throws(() => buildSnapshotCandidates(Buffer.concat([bytes, Buffer.from(" ")]), digest(bytes), configuration, css), /checksum mismatch/);
  assert.throws(() => buildSnapshotCandidates(bytes, "", configuration, css), /independently supplied SHA-256/);
});

test("rejects malformed schemas, missing modes, and invalid aliases", () => {
  const original = normalizeLocalVariablesResponse(syntheticFixture());
  const cases = [
    [(value) => { value.schemaVersion = 2; }, /schema version/],
    [(value) => { value.extra = true; }, /snapshot root/],
    [(value) => { value.collections.push(structuredClone(value.collections[0])); }, /Duplicate snapshot collection ID/],
    [(value) => { value.collections[0].variables.push(structuredClone(value.collections[0].variables[0])); }, /Duplicate snapshot variable ID/],
    [(value) => { value.collections[0].modes.push(structuredClone(value.collections[0].modes[0])); }, /Duplicate snapshot mode ID/],
    [(value) => { value.collections[0].variables[0].valuesByMode["unknown"] = { kind: "literal", value: 1 }; }, /unknown mode/],
    [(value) => { value.collections[0].variables[0].valuesByMode[modeIds[0]] = { kind: "other" }; }, /value kind/],
    [(value) => { value.collections[0].variables[1].valuesByMode[modeIds[0]].value.a = 1.1; }, /Invalid COLOR channel/],
    [(value) => { delete value.collections[0].variables[0].valuesByMode[modeIds[0]]; }, /lacks its/],
    [(value) => { value.collections[0].variables[0].valuesByMode[modeIds[0]] = { kind: "alias", targetVariableId: "missing" }; }, /Alias target is missing/],
    [(value) => { value.collections[0].variables[0].valuesByMode[modeIds[0]] = { kind: "alias", targetVariableId: value.collections[0].variables[0].id }; }, /Self-alias/]
  ];
  for (const [mutate, expected] of cases) {
    const snapshot = structuredClone(original);
    mutate(snapshot);
    assert.throws(() => build(snapshot), (error) => expected.test(error.cause?.message));
  }
  const incompatible = structuredClone(original);
  incompatible.collections[0].variables.find(({ id }) => id === "synthetic-base").resolvedType = "FLOAT";
  assert.throws(() => build(incompatible), (error) => /incompatible type/.test(error.cause?.message));
  const nonfinite = bytesOf(original).toString("utf8").replace("0.12345678901234568", "1e400");
  const bytes = Buffer.from(nonfinite);
  assert.throws(() => buildSnapshotCandidates(bytes, digest(bytes), configuration, css),
    (error) => /non-finite/.test(error.cause?.message));
});

test("requires explicit mappings and validates native roles without adding Web roles", () => {
  const snapshot = normalizeLocalVariablesResponse(syntheticFixture());
  assert.throws(() => build(snapshot, {}), /explicitly supply/);
  const withRole = { ...configuration, requiredRoles: ["accent"], roleMappings: { accent: "synthetic-base" } };
  const files = new Map(build(snapshot, withRole).files.map(([parts, content]) => [parts.join("/"), content]));
  assert.match(files.get("android/values/colors.generated.xml"), /name="ascom_accent"/);
  assert.match(files.get("ios/PulseColors.generated.swift"), /case accent/);
  assert.doesNotMatch(files.get("web/pulse-light-candidate.css"), /--accent/);
  assert.throws(() => build(snapshot, { ...withRole, roleMappings: {} }),
    (error) => /Missing or ambiguous semantic role/.test(error.cause?.message));
});

test("writes only to a new private directory and never overwrites existing output", (t) => {
  const workspace = temp(t);
  const snapshot = bytesOf(normalizeLocalVariablesResponse(syntheticFixture()));
  const input = workspace.file("snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(configuration));
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), configuration, css);
  const output = workspace.trackOutput("candidates", bundle);
  assert.throws(() => generateSnapshotCandidates(input, "0".repeat(64), output, config), /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  const result = generateSnapshotCandidates(input, digest(snapshot), output, config);
  assert.equal(result.outputPath, output);
  for (const [parts, content] of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /already exists/);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(REPOSITORY_ROOT, "private-candidates"), config), /outside the repository/);
});

test("rejects a junction in the output path", (t) => {
  const workspace = temp(t);
  const snapshot = bytesOf(normalizeLocalVariablesResponse(syntheticFixture()));
  const input = workspace.file("snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(configuration));
  const target = path.join(workspace.root, "target");
  const link = path.join(workspace.root, "link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, "junction");
  try {
    assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(link, "candidates"), config), /symlinks or junctions/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(target);
  }
});

test("adds an opt-in typography candidate and private validation report", () => {
  const { response, options } = typographyFixture();
  const normalized = normalizeLocalVariablesResponse(response);
  const bytes = bytesOf(normalized);
  const productionTypography = `:root {
    --type-synthetic-role-font: "Inter";
    --type-synthetic-role-weight: Regular;
    --type-synthetic-role-size: 13px;
  }`;
  const bundle = buildSnapshotCandidates(bytes, digest(bytes), options, css, productionTypography);
  assert.equal(bundle.files.length, 18);
  assert.deepEqual(bundle, buildSnapshotCandidates(bytes, digest(bytes), options, css, productionTypography));
  const files = new Map(bundle.files.map(([parts, content]) => [parts.join("/"), content]));
  assert.match(files.get("web/pulse-typography-candidate.css"), /--type-synthetic-role-tracking: -0\.5px;/);
  assert.match(files.get("web/pulse-typography-candidate.css"), /--type-synthetic-role-weight-emphasized: 600;/);
  const report = JSON.parse(files.get("web/typography-report.json"));
  assert.deepEqual(report.validation, {
    status: "passed",
    roleCount: 1,
    propertyCount: 6,
    aliasCount: 1,
    emphasizedRoleCount: 1,
    collectionModeSelections: {
      "VariableCollectionId:55064:15508": "55064:2",
      "VariableCollectionId:55064:15502": "55064:0"
    }
  });
  assert.deepEqual(report.comparison.matchingNames, ["--type-synthetic-role-font", "--type-synthetic-role-size"]);
  assert.deepEqual(report.comparison.weightFormatDifferingNames, ["--type-synthetic-role-weight"]);
  assert.equal(report.comparison.candidateOnlyNames.length, 3);
  assert.equal(report.comparison.differingNames.length, 0);
  assert.equal(report.comparison.productionOnlyNames.length, 0);

  const colorOnly = buildSnapshotCandidates(bytes, digest(bytes), { ...options, includeWebTypography: false }, css);
  assert.equal(colorOnly.files.length, 16);
  for (const [parts, content] of colorOnly.files) assert.equal(files.get(parts.join("/")), content);

  const reordered = structuredClone(response);
  reordered.meta.variableCollections = Object.fromEntries(Object.entries(reordered.meta.variableCollections).reverse());
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  const reorderedBytes = bytesOf(normalizeLocalVariablesResponse(reordered));
  assert.deepEqual(buildSnapshotCandidates(reorderedBytes, digest(reorderedBytes), options, css, productionTypography), bundle);
});

test("rejects invalid opted-in typography and requires the comparison input", () => {
  const { response, options } = typographyFixture();
  const original = normalizeLocalVariablesResponse(response);
  const bytes = bytesOf(original);
  assert.throws(() => buildSnapshotCandidates(bytes, "0".repeat(64), options, css, ":root {}"), /checksum mismatch/);
  assert.throws(() => buildSnapshotCandidates(bytes, digest(bytes), { ...options, includeWebTypography: "yes" }, css),
    /includeWebTypography option must be a boolean/);
  assert.throws(() => buildSnapshotCandidates(bytes, digest(bytes), options, css),
    (error) => /Typography candidate generation failed/.test(error.message) && /must be a string/.test(error.cause?.message));
  const missingProperty = structuredClone(original);
  const typescale = missingProperty.collections.find(({ id }) => id === "VariableCollectionId:55064:15508");
  typescale.variables = typescale.variables.filter(({ id }) => id !== "synthetic-type-size");
  const missingBytes = bytesOf(missingProperty);
  assert.throws(() => buildSnapshotCandidates(missingBytes, digest(missingBytes), options, css, ":root {}"),
    (error) => /Typography candidate generation failed/.test(error.message) && /Missing typography property Size/.test(error.cause?.message));

  const invalidWeight = structuredClone(original);
  invalidWeight.collections.flatMap(({ variables }) => variables).find(({ id }) => id === "synthetic-type-weight")
    .valuesByMode["55064:2"].value = "Bold";
  const invalidBytes = bytesOf(invalidWeight);
  assert.throws(() => buildSnapshotCandidates(invalidBytes, digest(invalidBytes), options, css, ":root {}"),
    (error) => /Unsupported Web typography weight/.test(error.cause?.message));

  const missingFontCollection = structuredClone(original);
  missingFontCollection.collections = missingFontCollection.collections.filter(({ id }) => id !== "VariableCollectionId:55064:15502");
  missingFontCollection.collections.flatMap(({ variables }) => variables).find(({ id }) => id === "synthetic-type-font")
    .valuesByMode["55064:2"] = { kind: "literal", value: "Inter" };
  const missingFontOptions = structuredClone(options);
  missingFontOptions.validationConfiguration.collections = missingFontOptions.validationConfiguration.collections.filter(
    ({ id }) => id !== "VariableCollectionId:55064:15502"
  );
  const missingFontBytes = bytesOf(missingFontCollection);
  assert.throws(() => buildSnapshotCandidates(missingFontBytes, digest(missingFontBytes), missingFontOptions, css, ":root {}"),
    (error) => /configured typography collection or mode is missing/.test(error.cause?.message));
});

test("writes opted-in typography only inside a new private candidate directory", (t) => {
  const workspace = temp(t);
  const { response, options } = typographyFixture();
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const input = workspace.file("snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(options));
  const productionTypography = fs.readFileSync(CURRENT_TYPOGRAPHY_CSS, "utf8");
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), options, css, productionTypography);
  const output = workspace.trackOutput("typography-candidates", bundle);
  assert.throws(() => generateSnapshotCandidates(input, "0".repeat(64), output, config), /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  const invalid = normalizeLocalVariablesResponse(response);
  invalid.collections.flatMap(({ variables }) => variables).find(({ id }) => id === "synthetic-type-weight")
    .valuesByMode["55064:2"].value = "Bold";
  const invalidBytes = bytesOf(invalid);
  const invalidInput = workspace.file("invalid-snapshot.json", invalidBytes);
  assert.throws(() => generateSnapshotCandidates(invalidInput, digest(invalidBytes), output, config),
    /Typography candidate generation failed/);
  assert.equal(fs.existsSync(output), false);
  generateSnapshotCandidates(input, digest(snapshot), output, config);
  for (const [parts, content] of bundle.files) {
    assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  }
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /already exists/);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(REPOSITORY_ROOT, "private-candidates"), config),
    /outside the repository/);
});

test("adds shape independently of typography and preserves existing files", () => {
  const { response, options } = shapeFixture(true);
  const bytes = bytesOf(normalizeLocalVariablesResponse(response));
  const typographyCss = ':root { --type-synthetic-role-font: "Inter"; }';
  const shapeCss = ":root { --shape-corner-synthetic-small: 7px; --shape-corner-production-only: 2px; }";
  const render = (typography, shape) => buildSnapshotCandidates(bytes, digest(bytes), {
    ...options, includeWebTypography: typography, includeWebShape: shape
  }, css, typographyCss, shapeCss);
  const colorOnly = render(false, false);
  const typographyOnly = render(true, false);
  const shapeOnly = render(false, true);
  const combined = render(true, true);
  assert.deepEqual([colorOnly.files.length, typographyOnly.files.length, shapeOnly.files.length, combined.files.length], [16, 18, 18, 20]);
  const fileMap = (bundle) => new Map(bundle.files.map(([parts, content]) => [parts.join("/"), content]));
  const colorFiles = fileMap(colorOnly);
  const typographyFiles = fileMap(typographyOnly);
  const shapeFiles = fileMap(shapeOnly);
  const combinedFiles = fileMap(combined);
  for (const [name, content] of colorFiles) {
    assert.equal(typographyFiles.get(name), content);
    assert.equal(shapeFiles.get(name), content);
    assert.equal(combinedFiles.get(name), content);
  }
  for (const [name, content] of typographyFiles) assert.equal(combinedFiles.get(name), content);
  for (const [name, content] of shapeFiles) assert.equal(combinedFiles.get(name), content);
  assert.equal(typographyFiles.has("web/pulse-shape-candidate.css"), false);
  assert.equal(shapeFiles.has("web/pulse-typography-candidate.css"), false);
  assert.match(shapeFiles.get("web/pulse-shape-candidate.css"), /--shape-corner-synthetic-alias: 7px;/);
  assert.match(shapeFiles.get("web/pulse-shape-candidate.css"), /--shape-corner-synthetic-small: 7px;/);
  const report = JSON.parse(shapeFiles.get("web/shape-report.json"));
  assert.deepEqual(report.validation, {
    status: "passed",
    cornerCount: 2,
    aliasCount: 1,
    collectionModeSelections: { [PULSE_SHAPE_COLLECTION_ID]: PULSE_SHAPE_MODE_ID }
  });
  assert.deepEqual(report.comparison.matchingNames, ["--shape-corner-synthetic-small"]);
  assert.deepEqual(report.comparison.candidateOnlyNames, ["--shape-corner-synthetic-alias"]);
  assert.deepEqual(report.comparison.productionOnlyNames, ["--shape-corner-production-only"]);
  assert.deepEqual(combined, render(true, true));

  const reordered = structuredClone(response);
  reordered.meta.variableCollections = Object.fromEntries(Object.entries(reordered.meta.variableCollections).reverse());
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  const reorderedBytes = bytesOf(normalizeLocalVariablesResponse(reordered));
  assert.deepEqual(buildSnapshotCandidates(reorderedBytes, digest(reorderedBytes), options, css, typographyCss, shapeCss), combined);

  const omittedOptions = { ...options };
  delete omittedOptions.includeWebShape;
  delete omittedOptions.includeWebTypography;
  assert.deepEqual(buildSnapshotCandidates(bytes, digest(bytes), omittedOptions, css), colorOnly);
});

test("rejects invalid opted-in shape, modes, options, and checksum", () => {
  const { response, options } = shapeFixture();
  const original = normalizeLocalVariablesResponse(response);
  const bytes = bytesOf(original);
  const run = (snapshot, config = options, shapeCss = ":root {}") => {
    const snapshotBytes = bytesOf(snapshot);
    return buildSnapshotCandidates(snapshotBytes, digest(snapshotBytes), config, css, undefined, shapeCss);
  };
  assert.throws(() => buildSnapshotCandidates(bytes, "0".repeat(64), options, css, undefined, ":root {}"), /checksum mismatch/);
  assert.throws(() => run(original, { ...options, includeWebShape: "yes" }), /includeWebShape option must be a boolean/);
  assert.throws(() => buildSnapshotCandidates(bytes, digest(bytes), options, css),
    (error) => /Shape candidate generation failed/.test(error.message) && /must be a string/.test(error.cause?.message));
  const missingCollection = structuredClone(original);
  missingCollection.collections = missingCollection.collections.filter(({ id }) => id !== PULSE_SHAPE_COLLECTION_ID);
  const missingOptions = structuredClone(options);
  missingOptions.validationConfiguration.collections = missingOptions.validationConfiguration.collections.filter(({ id }) => id !== PULSE_SHAPE_COLLECTION_ID);
  assert.throws(() => run(missingCollection, missingOptions),
    (error) => /Shape candidate generation failed/.test(error.message) && /Shape collection .* is missing/.test(error.cause?.message));

  const missingMode = structuredClone(original);
  const shape = missingMode.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID);
  shape.defaultModeId = "synthetic-other-mode";
  shape.modes[0].id = "synthetic-other-mode";
  for (const variable of shape.variables) {
    variable.valuesByMode["synthetic-other-mode"] = variable.valuesByMode[PULSE_SHAPE_MODE_ID];
    delete variable.valuesByMode[PULSE_SHAPE_MODE_ID];
  }
  const modeOptions = structuredClone(options);
  modeOptions.validationConfiguration.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).modeIds = ["synthetic-other-mode"];
  assert.throws(() => run(missingMode, modeOptions),
    (error) => /Shape candidate generation failed/.test(error.message) && /Shape mode .* is missing/.test(error.cause?.message));

  const negative = structuredClone(original);
  negative.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables.find(({ id }) => id === "synthetic-radius")
    .valuesByMode[PULSE_SHAPE_MODE_ID].value = -3;
  assert.throws(() => run(negative),
    (error) => /Shape candidate generation failed/.test(error.message) && /Invalid FLOAT shape value/.test(error.cause?.message));
  const wrongType = structuredClone(original);
  for (const variable of wrongType.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables) variable.resolvedType = "STRING";
  assert.throws(() => run(wrongType),
    (error) => /Shape candidate generation failed/.test(error.message) && /Incompatible shape type/.test(error.cause?.message));
});

test("writes opted-in shape only to a new private path after validation", (t) => {
  const workspace = temp(t);
  const { response, options } = shapeFixture();
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const input = workspace.file("snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(options));
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), options, css, undefined, fs.readFileSync(CURRENT_SHAPE_CSS, "utf8"));
  const output = workspace.trackOutput("shape-candidates", bundle);
  assert.throws(() => generateSnapshotCandidates(input, "0".repeat(64), output, config), /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  const invalid = normalizeLocalVariablesResponse(response);
  invalid.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables.find(({ id }) => id === "synthetic-radius")
    .valuesByMode[PULSE_SHAPE_MODE_ID].value = -1;
  const invalidBytes = bytesOf(invalid);
  const invalidInput = workspace.file("invalid-shape.json", invalidBytes);
  assert.throws(() => generateSnapshotCandidates(invalidInput, digest(invalidBytes), output, config), /Shape candidate generation failed/);
  assert.equal(fs.existsSync(output), false);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(REPOSITORY_ROOT, "private-shape-candidates"), config), /outside the repository/);
  const target = path.join(workspace.root, "shape-target");
  const link = path.join(workspace.root, "shape-link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, "junction");
  try {
    assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(link, "candidates"), config), /symlinks or junctions/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(target);
  }
  generateSnapshotCandidates(input, digest(snapshot), output, config);
  for (const [parts, content] of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /already exists/);
});

test("adds iOS shape independently of Web shape and preserves provenance", () => {
  const { response, options } = shapeFixture();
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const baseOptions = { ...options, includeWebShape: false };
  const base = buildSnapshotCandidates(snapshot, digest(snapshot), baseOptions, css);
  const disabled = buildSnapshotCandidates(snapshot, digest(snapshot), { ...baseOptions, includeIosShape: false }, css);
  const enabledOptions = { ...baseOptions, includeIosShape: true };
  const enabled = buildSnapshotCandidates(snapshot, digest(snapshot), enabledOptions, css);
  assert.deepEqual(disabled, base);
  assert.deepEqual(enabled, buildSnapshotCandidates(snapshot, digest(snapshot), enabledOptions, css));
  assert.equal(base.files.length, 16);
  assert.equal(enabled.files.length, 18);
  const files = new Map(enabled.files.map(([parts, content]) => [parts.join("/"), content]));
  for (const [parts, content] of base.files) assert.equal(files.get(parts.join("/")), content);
  assert.equal(files.has("web/pulse-shape-candidate.css"), false);
  assert.match(files.get("ios/PulseCornerRadius.generated.swift"), /public static let syntheticSmall: CGFloat = 7/);
  assert.match(files.get("ios/PulseCornerRadius.generated.swift"), /public static let syntheticAlias: CGFloat = 7/);
  const report = JSON.parse(files.get("ios/shape-report.json"));
  assert.equal(report.collectionId, PULSE_SHAPE_COLLECTION_ID);
  assert.equal(report.modeId, PULSE_SHAPE_MODE_ID);
  assert.equal(report.corners.length, 2);
  const alias = report.corners.find(({ id }) => id === "synthetic-alias");
  assert.deepEqual(alias.aliasChain, ["synthetic-radius-alias", "synthetic-radius"]);
  assert.deepEqual(alias.provenance.map(({ variableId }) => variableId), alias.aliasChain);
  assert.equal(alias.value, 7);

  const reordered = structuredClone(response);
  reordered.meta.variableCollections = Object.fromEntries(Object.entries(reordered.meta.variableCollections).reverse());
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  const reorderedBytes = bytesOf(normalizeLocalVariablesResponse(reordered));
  assert.deepEqual(buildSnapshotCandidates(reorderedBytes, digest(reorderedBytes), enabledOptions, css), enabled);
});

test("rejects invalid opted-in iOS shape collection, mode, values and configuration", () => {
  const { response, options } = shapeFixture();
  const original = normalizeLocalVariablesResponse(response);
  const config = { ...options, includeWebShape: false, includeIosShape: true };
  const run = (snapshot, settings = config) => {
    const bytes = bytesOf(snapshot);
    return buildSnapshotCandidates(bytes, digest(bytes), settings, css);
  };
  const bytes = bytesOf(original);
  assert.throws(() => buildSnapshotCandidates(bytes, "0".repeat(64), config, css), /checksum mismatch/);
  assert.throws(() => run(original, { ...config, includeIosShape: "yes" }), /includeIosShape option must be a boolean/);
  const missingCollection = structuredClone(original);
  missingCollection.collections = missingCollection.collections.filter(({ id }) => id !== PULSE_SHAPE_COLLECTION_ID);
  const missingOptions = structuredClone(config);
  missingOptions.validationConfiguration.collections = missingOptions.validationConfiguration.collections.filter(
    ({ id }) => id !== PULSE_SHAPE_COLLECTION_ID
  );
  assert.throws(() => run(missingCollection, missingOptions),
    (error) => /iOS shape candidate generation failed/.test(error.message) && /Shape collection .* is missing/.test(error.cause?.message));
  assert.equal(run(missingCollection, { ...missingOptions, includeIosShape: false }).files.length, 16);

  const missingMode = structuredClone(original);
  const shape = missingMode.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID);
  shape.defaultModeId = "synthetic-other-mode";
  shape.modes[0].id = "synthetic-other-mode";
  for (const variable of shape.variables) {
    variable.valuesByMode["synthetic-other-mode"] = variable.valuesByMode[PULSE_SHAPE_MODE_ID];
    delete variable.valuesByMode[PULSE_SHAPE_MODE_ID];
  }
  const modeOptions = structuredClone(config);
  modeOptions.validationConfiguration.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).modeIds = ["synthetic-other-mode"];
  assert.throws(() => run(missingMode, modeOptions),
    (error) => /iOS shape candidate generation failed/.test(error.message) && /Shape mode .* is missing/.test(error.cause?.message));

  const invalidValue = structuredClone(original);
  invalidValue.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables.find(({ id }) => id === "synthetic-radius")
    .valuesByMode[PULSE_SHAPE_MODE_ID].value = -1;
  assert.throws(() => run(invalidValue),
    (error) => /iOS shape candidate generation failed/.test(error.message) && /Invalid FLOAT shape value/.test(error.cause?.message));
  const invalidName = structuredClone(original);
  invalidName.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables.find(({ id }) => id === "synthetic-radius")
    .name = "Corner/Class";
  assert.throws(() => run(invalidName),
    (error) => /iOS shape candidate generation failed/.test(error.message) && /Reserved iOS shape identifier/.test(error.cause?.message));
});

test("writes iOS shape only to a new private directory after validation", (t) => {
  const workspace = temp(t);
  const { response, options } = shapeFixture();
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const settings = { ...options, includeWebShape: false, includeIosShape: true };
  const input = workspace.file("ios-shape-snapshot.json", snapshot);
  const config = workspace.file("ios-shape-config.json", JSON.stringify(settings));
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), settings, css);
  const output = workspace.trackOutput("ios-shape-candidates", bundle);
  assert.throws(() => generateSnapshotCandidates(input, "0".repeat(64), output, config), /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  const invalid = normalizeLocalVariablesResponse(response);
  invalid.collections.find(({ id }) => id === PULSE_SHAPE_COLLECTION_ID).variables.find(({ id }) => id === "synthetic-radius")
    .name = "Corner/Class";
  const invalidBytes = bytesOf(invalid);
  const invalidInput = workspace.file("invalid-ios-shape-snapshot.json", invalidBytes);
  const combinedConfig = workspace.file("combined-ios-shape-config.json", JSON.stringify({ ...settings, includeWebShape: true }));
  assert.throws(() => generateSnapshotCandidates(invalidInput, digest(invalidBytes), output, combinedConfig),
    (error) => /iOS shape candidate generation failed/.test(error.message) && /Reserved iOS shape identifier/.test(error.cause?.message));
  assert.equal(fs.existsSync(output), false);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(REPOSITORY_ROOT, "private-ios-shape"), config),
    /outside the repository/);
  const target = path.join(workspace.root, "ios-shape-target");
  const link = path.join(workspace.root, "ios-shape-link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, "junction");
  try {
    assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(link, "candidates"), config),
      /symlinks or junctions/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(target);
  }
  generateSnapshotCandidates(input, digest(snapshot), output, config);
  for (const [parts, content] of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /already exists/);
});

test("adds deterministic opt-in XCAssets and preserves all existing candidate files", () => {
  const response = syntheticFixture();
  const options = { ...configuration, requiredRoles: ["accent"], roleMappings: { accent: "synthetic-alias" } };
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const base = buildSnapshotCandidates(snapshot, digest(snapshot), options, css);
  const disabled = buildSnapshotCandidates(snapshot, digest(snapshot), { ...options, includeIosXcassets: false }, css);
  const enabled = buildSnapshotCandidates(snapshot, digest(snapshot), { ...options, includeIosXcassets: true }, css);
  assert.deepEqual(disabled, base);
  assert.deepEqual(enabled, buildSnapshotCandidates(snapshot, digest(snapshot), { ...options, includeIosXcassets: true }, css));
  const files = new Map(enabled.files.map(([parts, content]) => [parts.join("/"), content]));
  for (const [parts, content] of base.files) assert.equal(files.get(parts.join("/")), content);
  assert.equal(base.files.length, 16);
  assert.equal(enabled.files.length, 22);
  for (const name of ["accent", "syntheticAlias", "syntheticBase", "syntheticTransparent"]) {
    assert.ok(files.has(`ios/PulseColors.xcassets/${name}.colorset/Contents.json`));
  }
  assert.deepEqual(JSON.parse(files.get("ios/PulseColors.xcassets/Contents.json")), {
    info: { author: "xcode", version: 1 }
  });
  const colors = JSON.parse(files.get("ios/PulseColors.xcassets/accent.colorset/Contents.json")).colors;
  assert.equal(colors.length, 2);
  assert.equal(colors[0].color.components.red, "0.0");
  assert.equal(colors[1].color.components.red, "0.3");
  assert.deepEqual(colors[1].appearances, [{ appearance: "luminosity", value: "dark" }]);
  const report = JSON.parse(files.get("ios/xcassets-report.json"));
  assert.equal(report.validation.variableCount, 3);
  assert.equal(report.assets.length, 4);
  const role = report.assets.find(({ role: name }) => name === "accent");
  assert.equal(role.variableId, "synthetic-alias");
  assert.deepEqual(role.appearances.map(({ modeId }) => modeId), ["60796:0", "60796:3"]);
  assert.deepEqual(role.appearances[0].aliasChain, ["synthetic-alias", "synthetic-base"]);

  const reordered = structuredClone(response);
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  reordered.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].modes.reverse();
  const reorderedBytes = bytesOf(normalizeLocalVariablesResponse(reordered));
  assert.deepEqual(
    buildSnapshotCandidates(reorderedBytes, digest(reorderedBytes), { ...options, includeIosXcassets: true }, css),
    enabled
  );
});

test("supports XCAssets together with the existing typography opt-in", () => {
  const { response, options } = typographyFixture();
  const bytes = bytesOf(normalizeLocalVariablesResponse(response));
  const typographyCss = ":root {}";
  const typography = buildSnapshotCandidates(bytes, digest(bytes), options, css, typographyCss);
  const combined = buildSnapshotCandidates(bytes, digest(bytes), { ...options, includeIosXcassets: true }, css, typographyCss);
  const combinedFiles = new Map(combined.files.map(([parts, content]) => [parts.join("/"), content]));
  for (const [parts, content] of typography.files) assert.equal(combinedFiles.get(parts.join("/")), content);
  assert.ok(combinedFiles.has("ios/PulseColors.xcassets/Contents.json"));
  assert.ok(combinedFiles.has("ios/xcassets-report.json"));
});

test("generates XCAssets for synthetic percent names through the snapshot workflow", () => {
  const response = syntheticFixture();
  response.meta.variables["synthetic-base"].name = "Synthetic/Tint 37%";
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const options = { ...configuration, includeIosXcassets: true };
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), options, css);
  const files = new Map(bundle.files.map(([parts, content]) => [parts.join("/"), content]));
  assert.ok(files.has("ios/PulseColors.xcassets/syntheticTint37.colorset/Contents.json"));
  const report = JSON.parse(files.get("ios/xcassets-report.json"));
  const asset = report.assets.find(({ assetName }) => assetName === "syntheticTint37");
  assert.equal(asset.sourceName, "Synthetic/Tint 37%");
  assert.equal(asset.appearances[0].provenance[0].name, "Synthetic/Tint 37%");
});

test("rejects unsafe and colliding generated file paths", () => {
  const file = (parts) => [parts, "{}"];
  for (const parts of [
    ["ios", "..", "escape"],
    ["ios", "foo/bar"],
    ["ios", "foo\\bar"],
    ["ios", "C:", "escape"],
    ["ios", "CON.colorset", "Contents.json"],
    ["ios", ".hidden"],
    ["ios", "trailing."],
    ["ios", "a".repeat(256)],
    ["other", "candidate"]
  ]) {
    assert.throws(() => validateCandidatePaths([file(parts)]), /Invalid candidate file path/);
  }
  for (const paths of [
    [["ios", "same"], ["ios", "same"]],
    [["ios", "same"], ["ios", "SAME"]],
    [["ios", "same"], ["ios", "same", "child"]],
    [["ios", "Foo", "a"], ["ios", "foo", "b"]]
  ]) {
    assert.throws(() => validateCandidatePaths(paths.map(file)), /Duplicate or conflicting candidate file path/);
  }
});

test("rejects invalid XCAssets options and names before creating output", (t) => {
  const workspace = temp(t);
  const response = syntheticFixture();
  response.meta.variables["synthetic-base"].name = "Synthetic/Bad?Name";
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const options = { ...configuration, includeIosXcassets: true };
  assert.throws(() => buildSnapshotCandidates(snapshot, "0".repeat(64), options, css), /checksum mismatch/);
  assert.throws(() => buildSnapshotCandidates(snapshot, digest(snapshot), { ...options, includeIosXcassets: "yes" }, css),
    /includeIosXcassets option must be a boolean/);
  assert.throws(() => buildSnapshotCandidates(snapshot, digest(snapshot), options, css),
    (error) => /XCAssets candidate generation failed/.test(error.message) && /Invalid XCAssets source name/.test(error.cause?.message));
  assert.equal(buildSnapshotCandidates(snapshot, digest(snapshot), { ...options, includeIosXcassets: false }, css).files.length, 16);
  const input = workspace.file("invalid-snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(options));
  const output = path.join(workspace.root, "must-not-exist");
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /XCAssets candidate generation failed/);
  assert.equal(fs.existsSync(output), false);
});

test("writes opted-in XCAssets only inside a new private output directory", (t) => {
  const workspace = temp(t);
  const snapshot = bytesOf(normalizeLocalVariablesResponse(syntheticFixture()));
  const options = { ...configuration, includeIosXcassets: true };
  const input = workspace.file("snapshot.json", snapshot);
  const config = workspace.file("config.json", JSON.stringify(options));
  const bundle = buildSnapshotCandidates(snapshot, digest(snapshot), options, css);
  const output = workspace.trackOutput("xcassets-candidates", bundle);
  assert.throws(() => generateSnapshotCandidates(input, "0".repeat(64), output, config), /checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(REPOSITORY_ROOT, "private-xcassets"), config),
    /outside the repository/);
  const target = path.join(workspace.root, "target");
  const link = path.join(workspace.root, "link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, "junction");
  try {
    assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), path.join(link, "candidates"), config),
      /symlinks or junctions/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(target);
  }
  generateSnapshotCandidates(input, digest(snapshot), output, config);
  for (const [parts, content] of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  assert.throws(() => generateSnapshotCandidates(input, digest(snapshot), output, config), /already exists/);
});

test("combines both shape candidates and XCAssets independently with typography", (t) => {
  const workspace = temp(t);
  const { response, options } = shapeFixture(true);
  const snapshot = bytesOf(normalizeLocalVariablesResponse(response));
  const typographyCss = fs.readFileSync(CURRENT_TYPOGRAPHY_CSS, "utf8");
  const shapeCss = fs.readFileSync(CURRENT_SHAPE_CSS, "utf8");
  const render = (typography, shape, iosShape, xcassets) => buildSnapshotCandidates(snapshot, digest(snapshot), {
    ...options, includeWebTypography: typography, includeWebShape: shape, includeIosShape: iosShape,
    includeIosXcassets: xcassets
  }, css, typographyCss, shapeCss);
  const fileMap = (bundle) => new Map(bundle.files.map(([parts, content]) => [parts.join("/"), content]));
  const base = fileMap(render(false, false, false, false));
  const typography = fileMap(render(true, false, false, false));
  const shape = fileMap(render(false, true, false, false));
  const iosShape = fileMap(render(false, false, true, false));
  const xcassets = fileMap(render(false, false, false, true));

  for (const typographyEnabled of [false, true]) {
    for (const shapeEnabled of [false, true]) {
      for (const iosShapeEnabled of [false, true]) {
        for (const xcassetsEnabled of [false, true]) {
          const bundle = render(typographyEnabled, shapeEnabled, iosShapeEnabled, xcassetsEnabled);
          const files = fileMap(bundle);
          assert.equal(files.size, 16 + (typographyEnabled ? 2 : 0) + (shapeEnabled ? 2 : 0) +
            (iosShapeEnabled ? 2 : 0) + (xcassetsEnabled ? 5 : 0));
          for (const [enabled, expected] of [
            [true, base], [typographyEnabled, typography], [shapeEnabled, shape],
            [iosShapeEnabled, iosShape], [xcassetsEnabled, xcassets]
          ]) {
            if (enabled) for (const [name, content] of expected) assert.equal(files.get(name), content);
          }
          assert.equal(files.has("web/pulse-typography-candidate.css"), typographyEnabled);
          assert.equal(files.has("web/pulse-shape-candidate.css"), shapeEnabled);
          assert.equal(files.has("ios/PulseCornerRadius.generated.swift"), iosShapeEnabled);
          assert.equal(files.has("ios/shape-report.json"), iosShapeEnabled);
          assert.equal(files.has("ios/PulseColors.xcassets/Contents.json"), xcassetsEnabled);
          assert.deepEqual(bundle, render(typographyEnabled, shapeEnabled, iosShapeEnabled, xcassetsEnabled));
        }
      }
    }
  }

  assert.throws(() => buildSnapshotCandidates(snapshot, digest(snapshot), {
    ...options, includeWebShape: "yes", includeIosXcassets: true
  }, css, typographyCss, shapeCss), /includeWebShape option must be a boolean/);
  assert.throws(() => buildSnapshotCandidates(snapshot, digest(snapshot), {
    ...options, includeWebShape: true, includeIosXcassets: "yes"
  }, css, typographyCss, shapeCss), /includeIosXcassets option must be a boolean/);

  const combinedOptions = { ...options, includeIosShape: true, includeIosXcassets: true };
  const combined = render(true, true, true, true);
  const input = workspace.file("combined-snapshot.json", snapshot);
  const config = workspace.file("combined-config.json", JSON.stringify(combinedOptions));
  const output = workspace.trackOutput("combined-candidates", combined);
  generateSnapshotCandidates(input, digest(snapshot), output, config);
  for (const [parts, content] of combined.files) {
    assert.equal(fs.readFileSync(path.join(output, ...parts), "utf8"), content);
  }
});
