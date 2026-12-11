import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { CURRENT_CSS, REPOSITORY_ROOT } from "../src/config.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "../src/figma/normalizer.mjs";
import { buildPulseColorModel, PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { buildFigmaWebCandidates } from "../src/figma/web-candidate.mjs";
import { buildAndroidViewsCandidates } from "../src/figma/android-views-candidate.mjs";
import { buildIosCandidates } from "../src/figma/ios-candidate.mjs";
import { syntheticFixture, verifySyntheticBundle } from "../src/figma/synthetic-artifacts.mjs";
import { buildSnapshotCandidates, generateSnapshotCandidates } from "../src/figma/snapshot-candidates.mjs";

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
      dirs.push(output, path.join(output, "web"), path.join(output, "android"),
        path.join(output, "android", "values"), path.join(output, "android", "values-night"),
        path.join(output, "ios"));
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
