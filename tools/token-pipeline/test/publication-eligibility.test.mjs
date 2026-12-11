import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "../src/figma/normalizer.mjs";
import { syntheticFixture } from "../src/figma/synthetic-artifacts.mjs";
import { assessPublicationEligibility } from "../src/figma/publication-eligibility.mjs";
import { buildSnapshotCandidates } from "../src/figma/snapshot-candidates.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];

function fixture(crossCollection = false) {
  const response = syntheticFixture();
  response.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].hiddenFromPublishing = false;
  for (const variable of Object.values(response.meta.variables)) variable.hiddenFromPublishing = false;
  const configuration = {
    modeMappingsByPulseMode: {},
    requiredRoles: [],
    roleMappings: {},
    validationConfiguration: {
      collections: [{ id: PULSE_COLOR_COLLECTION_ID, modeIds: [...modeIds] }],
      theme: { collectionId: PULSE_COLOR_COLLECTION_ID, lightModeId: modeIds[0], darkModeId: modeIds[3] }
    }
  };
  if (crossCollection) {
    response.meta.variableCollections["synthetic-other"] = {
      id: "synthetic-other", key: "synthetic-other-key", name: "Synthetic other",
      hiddenFromPublishing: false, defaultModeId: "synthetic-mode",
      modes: [{ modeId: "synthetic-mode", name: "Synthetic mode" }]
    };
    response.meta.variables["synthetic-external"] = {
      id: "synthetic-external", key: "synthetic-external-key", name: "Synthetic external",
      variableCollectionId: "synthetic-other", resolvedType: "COLOR", hiddenFromPublishing: false,
      valuesByMode: { "synthetic-mode": { r: 0.1, g: 0.2, b: 0.3, a: 0.4 } }
    };
    response.meta.variables["synthetic-alias"].valuesByMode[modeIds[5]] = {
      type: "VARIABLE_ALIAS", id: "synthetic-external"
    };
    configuration.modeMappingsByPulseMode[modeIds[5]] = { "synthetic-other": "synthetic-mode" };
    configuration.validationConfiguration.collections.push({ id: "synthetic-other", modeIds: ["synthetic-mode"] });
  }
  return { response, configuration };
}

function inputs(fixture, outputVariableIds = ["synthetic-alias"], dependencyVariableIds = ["synthetic-base"]) {
  const normalized = normalizeLocalVariablesResponse(fixture.response);
  const bytes = Buffer.from(serializeNormalizedVariables(normalized), "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    sha256,
    configuration: fixture.configuration,
    allowlist: { schemaVersion: 1, snapshotSha256: sha256, outputVariableIds, dependencyVariableIds }
  };
}

function assess(input) {
  return assessPublicationEligibility(input.bytes, input.sha256, input.configuration, input.allowlist);
}

test("assesses explicit output IDs across all six themes without exposing dependencies", () => {
  const input = inputs(fixture(true), ["synthetic-transparent", "synthetic-alias"], ["synthetic-base", "synthetic-external"]);
  const result = assess(input);
  assert.deepEqual(result.eligibleVariableIds, ["synthetic-alias", "synthetic-transparent"]);
  assert.equal(result.assessment, "eligibility-only");
  assert.equal(result.snapshotSha256, input.sha256);
  assert.deepEqual(result.themeIds, [
    "pulse-light-default", "pulse-light-high", "pulse-light-medium",
    "pulse-dark-default", "pulse-dark-high", "pulse-dark-medium"
  ]);
  const reordered = structuredClone(input.allowlist);
  reordered.outputVariableIds.reverse();
  reordered.dependencyVariableIds.reverse();
  assert.deepEqual(assess({ ...input, allowlist: reordered }), result);
  assert.deepEqual(assess(inputs(fixture(), [], [])).eligibleVariableIds, []);
});

test("requires a versioned allowlist bound to the independently verified snapshot", () => {
  const input = inputs(fixture());
  assert.throws(() => assess({ ...input, sha256: "0".repeat(64) }), /Snapshot SHA-256 checksum mismatch/);
  assert.throws(() => assess({ ...input, bytes: Buffer.concat([input.bytes, Buffer.from(" ")]) }), /Snapshot SHA-256 checksum mismatch/);
  assert.throws(() => assess({ ...input, allowlist: { ...input.allowlist, snapshotSha256: "0".repeat(64) } }), /allowlist snapshot SHA-256 mismatch/);
  assert.throws(() => assess({ ...input, allowlist: { ...input.allowlist, schemaVersion: 2 } }), /version 1 publication allowlist/);
  assert.throws(() => assess({ ...input, allowlist: null }), /version 1 publication allowlist/);
  assert.throws(() => assess({ ...input, allowlist: { ...input.allowlist, extra: true } }), /version 1 publication allowlist/);
  assert.throws(() => assess({ ...input, allowlist: { ...input.allowlist, dependencyVariableIds: null } }), /ID lists are required/);
});

test("rejects unknown, duplicate, malformed and non-output-collection IDs", () => {
  const input = inputs(fixture(true), ["synthetic-alias"], ["synthetic-base", "synthetic-external"]);
  for (const [field, values, expected] of [
    ["outputVariableIds", ["missing"], /unknown variable ID/],
    ["dependencyVariableIds", ["missing"], /unknown variable ID/],
    ["outputVariableIds", ["synthetic-alias", "synthetic-alias"], /Duplicate/],
    ["dependencyVariableIds", ["synthetic-alias"], /Duplicate/],
    ["dependencyVariableIds", [""], /Invalid publication allowlist/],
    ["outputVariableIds", ["synthetic-external"], /Duplicate|Pulse color collection/]
  ]) {
    assert.throws(() => assess({ ...input, allowlist: { ...input.allowlist, [field]: values } }), expected);
  }
  const externalOutput = { ...input.allowlist, outputVariableIds: ["synthetic-external"], dependencyVariableIds: [] };
  assert.throws(() => assess({ ...input, allowlist: externalOutput }), /Pulse color collection/);
});

test("rejects hidden or unknown selected-variable and collection publication status", () => {
  for (const [target, status] of [
    ["variable", true], ["variable", null], ["collection", true], ["collection", null]
  ]) {
    const data = fixture();
    const record = target === "variable"
      ? data.response.meta.variables["synthetic-alias"]
      : data.response.meta.variableCollections[PULSE_COLOR_COLLECTION_ID];
    if (status === null) delete record.hiddenFromPublishing;
    else record.hiddenFromPublishing = status;
    assert.throws(() => assess(inputs(data)), /Publication status must be explicitly false/);
  }
});

test("rejects hidden or unknown alias targets and target collections", () => {
  for (const [target, status] of [
    ["variable", true], ["variable", null], ["collection", true], ["collection", null]
  ]) {
    const data = fixture(true);
    const record = target === "variable"
      ? data.response.meta.variables["synthetic-external"]
      : data.response.meta.variableCollections["synthetic-other"];
    if (status === null) delete record.hiddenFromPublishing;
    else record.hiddenFromPublishing = status;
    assert.throws(() => assess(inputs(data, ["synthetic-alias"], ["synthetic-base", "synthetic-external"])),
      /Publication status must be explicitly false/);
  }
});

test("requires every mode-specific alias target to be explicitly allowlisted", () => {
  const data = fixture(true);
  assert.throws(() => assess(inputs(data, ["synthetic-alias"], ["synthetic-base"])), /Alias dependency is missing/);
  assert.throws(() => assess(inputs(data, ["synthetic-alias"], ["synthetic-external"])), /Alias dependency is missing/);
  const input = inputs(data, ["synthetic-alias", "synthetic-base"], ["synthetic-external"]);
  assert.deepEqual(assess(input).eligibleVariableIds, ["synthetic-alias", "synthetic-base"]);
  const missingMapping = structuredClone(input.configuration);
  missingMapping.modeMappingsByPulseMode = {};
  assert.throws(() => assess({ ...input, configuration: missingMapping }),
    (error) => /Explicit mode mapping required/.test(error.cause?.message));
  delete data.response.meta.variables["synthetic-external"];
  assert.throws(() => assess(inputs(data, ["synthetic-alias"], ["synthetic-base"])), /Snapshot validation failed/);
});

test("rejects semantic role publication", () => {
  const input = inputs(fixture());
  const configuration = { ...input.configuration, requiredRoles: ["accent"], roleMappings: { accent: "synthetic-alias" } };
  assert.throws(() => assess({ ...input, configuration }), /Semantic role publication is not supported/);
});

test("preserves private generation when publication status is hidden", () => {
  const data = fixture();
  data.response.meta.variables["synthetic-alias"].hiddenFromPublishing = true;
  const input = inputs(data);
  const bundle = buildSnapshotCandidates(input.bytes, input.sha256, input.configuration, ":root {}\n");
  assert.equal(bundle.files.length, 16);
  assert.throws(() => assess(input), /Publication status must be explicitly false/);
});
