import test from "node:test";
import assert from "node:assert/strict";

import { normalizeLocalVariablesResponse } from "../src/figma/normalizer.mjs";
import {
  buildPulseShapeModel,
  createShapeResolver,
  PULSE_SHAPE_COLLECTION_ID,
  PULSE_SHAPE_MODE_ID
} from "../src/figma/shape-model.mjs";
import {
  compareShapeCss,
  renderShapeWebCandidate
} from "../src/figma/shape-web-candidate.mjs";
import { renderShapeIosCandidate } from "../src/figma/shape-ios-candidate.mjs";

const expectedCorners = [
  ["None", 0],
  ["Extra-small", 4],
  ["Small", 8],
  ["Medium", 12],
  ["Large", 16],
  ["Large-increased", 20],
  ["Extra-large", 28],
  ["Extra-large-increased", 32],
  ["Extra-extra-large", 48],
  ["Full", 1000]
];

function fixture() {
  const variables = Object.fromEntries(expectedCorners.map(([name, value], index) => {
    const id = `corner-${index}`;
    return [id, {
      id,
      key: id,
      name: `Corner/${name}`,
      variableCollectionId: PULSE_SHAPE_COLLECTION_ID,
      resolvedType: "FLOAT",
      valuesByMode: { [PULSE_SHAPE_MODE_ID]: value }
    }];
  }));
  return normalizeLocalVariablesResponse({
    status: 200,
    error: false,
    meta: {
      variableCollections: {
        [PULSE_SHAPE_COLLECTION_ID]: {
          id: PULSE_SHAPE_COLLECTION_ID,
          key: "synthetic-shapes",
          name: "Synthetic shape",
          defaultModeId: "other-mode",
          modes: [
            { modeId: "other-mode", name: "Other" },
            { modeId: PULSE_SHAPE_MODE_ID, name: "Baseline" }
          ]
        }
      },
      variables
    }
  }, { sourceId: "synthetic" });
}

function addTargetCollection(data) {
  data.collections.push({
    id: "target-collection",
    modes: [{ id: "target-mode" }, { id: "other" }],
    variables: [{
      id: "target",
      name: "Primitive/Radius",
      resolvedType: "FLOAT",
      valuesByMode: {
        "target-mode": { kind: "literal", value: 3.5 },
        other: { kind: "literal", value: 99 }
      }
    }]
  });
  data.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID] = {
    kind: "alias",
    targetVariableId: "target"
  };
}

test("builds platform-neutral corners from normalized literals", () => {
  const data = fixture();
  const original = structuredClone(data);
  const model = buildPulseShapeModel(data);
  assert.deepEqual(model.source, { provider: "figma", id: "synthetic" });
  assert.equal(model.schemaVersion, 1);
  assert.equal(model.collectionId, PULSE_SHAPE_COLLECTION_ID);
  assert.equal(model.modeId, PULSE_SHAPE_MODE_ID);
  assert.deepEqual(model.collectionModeSelections, { [PULSE_SHAPE_COLLECTION_ID]: PULSE_SHAPE_MODE_ID });
  assert.deepEqual(
    Object.fromEntries(model.corners.map(({ id, value }) => [id, value])),
    Object.fromEntries(expectedCorners.map(([name, value]) => [name.toLowerCase(), value]))
  );
  const full = model.corners.find(({ id }) => id === "full");
  assert.deepEqual(full, {
    id: "full",
    variableId: "corner-9",
    name: "Corner/Full",
    resolvedType: "FLOAT",
    value: 1000,
    aliasChain: ["corner-9"],
    provenance: [{
      variableId: "corner-9",
      collectionId: PULSE_SHAPE_COLLECTION_ID,
      name: "Corner/Full",
      resolvedType: "FLOAT",
      modeId: PULSE_SHAPE_MODE_ID
    }]
  });
  assert.deepEqual(data, original);
});

test("resolves multi-hop aliases using explicitly selected modes and preserves provenance", () => {
  const data = fixture();
  addTargetCollection(data);
  data.collections[1].variables.push({
    id: "intermediate",
    name: "Primitive/Intermediate",
    resolvedType: "FLOAT",
    valuesByMode: { "target-mode": { kind: "alias", targetVariableId: "target" } }
  });
  data.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID].targetVariableId = "intermediate";
  const model = buildPulseShapeModel(data, { modeMappings: { "target-collection": "target-mode" } });
  const corner = model.corners.find(({ variableId }) => variableId === "corner-0");
  assert.equal(corner.value, 3.5);
  assert.deepEqual(corner.aliasChain, ["corner-0", "intermediate", "target"]);
  assert.deepEqual(corner.provenance, [
    { variableId: "corner-0", collectionId: PULSE_SHAPE_COLLECTION_ID, name: "Corner/None", resolvedType: "FLOAT", modeId: PULSE_SHAPE_MODE_ID },
    { variableId: "intermediate", collectionId: "target-collection", name: "Primitive/Intermediate", resolvedType: "FLOAT", modeId: "target-mode" },
    { variableId: "target", collectionId: "target-collection", name: "Primitive/Radius", resolvedType: "FLOAT", modeId: "target-mode" }
  ]);
});

test("resolves aliases within the shape collection", () => {
  const data = fixture();
  data.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID] = {
    kind: "alias", targetVariableId: "corner-1"
  };
  const corner = buildPulseShapeModel(data).corners.find(({ id }) => id === "none");
  assert.equal(corner.value, 4);
  assert.deepEqual(corner.aliasChain, ["corner-0", "corner-1"]);
});

test("rejects negative, non-finite, and non-numeric literal values", () => {
  for (const value of [-1, NaN, Infinity, -Infinity, "4", null, {}]) {
    const data = fixture();
    data.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID].value = value;
    assert.throws(() => buildPulseShapeModel(data), /Invalid FLOAT shape value/);
  }
});

test("rejects missing aliases, cycles, and incompatible source or target types", () => {
  const missing = fixture();
  missing.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID] = {
    kind: "alias", targetVariableId: "missing"
  };
  assert.throws(() => buildPulseShapeModel(missing), /Missing shape alias target missing/);

  const circular = fixture();
  circular.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID] = {
    kind: "alias", targetVariableId: "corner-1"
  };
  circular.collections[0].variables[1].valuesByMode[PULSE_SHAPE_MODE_ID] = {
    kind: "alias", targetVariableId: "corner-0"
  };
  assert.throws(() => buildPulseShapeModel(circular), /Circular shape alias/);

  const wrongSource = fixture();
  wrongSource.collections[0].variables[0].resolvedType = "STRING";
  assert.throws(() => buildPulseShapeModel(wrongSource), /Incompatible shape type/);
  const wrongTarget = fixture();
  addTargetCollection(wrongTarget);
  wrongTarget.collections[1].variables[0].resolvedType = "STRING";
  assert.throws(() => buildPulseShapeModel(wrongTarget, {
    modeMappings: { "target-collection": "target-mode" }
  }), /Incompatible shape type/);
});

test("requires valid explicit collection modes and mode values", () => {
  const data = fixture();
  addTargetCollection(data);
  assert.throws(() => buildPulseShapeModel(data), /Explicit mode mapping required/);
  assert.throws(() => buildPulseShapeModel(data, { modeMappings: { "target-collection": "missing" } }), /Invalid shape mode mapping/);
  assert.throws(() => buildPulseShapeModel(data, { modeMappings: { unknown: "mode" } }), /Invalid shape mode mapping/);
  assert.throws(() => buildPulseShapeModel(data, { modeMappings: { [PULSE_SHAPE_COLLECTION_ID]: "other-mode" } }), /Conflicting mode mapping/);
  assert.throws(() => buildPulseShapeModel(data, { modeMappings: null }), /Shape mode mappings must be an object/);
  delete data.collections[1].variables[0].valuesByMode["target-mode"];
  assert.throws(() => buildPulseShapeModel(data, { modeMappings: { "target-collection": "target-mode" } }), /Missing shape value/);
  const resolve = createShapeResolver(data);
  assert.throws(() => resolve("missing", PULSE_SHAPE_MODE_ID), /Missing source variable/);
  assert.throws(() => resolve("corner-0", "missing"), /Invalid shape mode/);
  assert.throws(() => resolve("corner-0", PULSE_SHAPE_MODE_ID, new Map([[PULSE_SHAPE_COLLECTION_ID, "other-mode"]])), /Conflicting mode mapping/);
});

test("rejects missing collection, mode, empty collection and malformed names or values", () => {
  const missing = fixture();
  missing.collections = [];
  assert.throws(() => buildPulseShapeModel(missing), /Shape collection .* is missing/);
  const mode = fixture();
  mode.collections[0].modes = [];
  assert.throws(() => buildPulseShapeModel(mode), /Shape mode .* is missing/);
  const empty = fixture();
  empty.collections[0].variables = [];
  assert.throws(() => buildPulseShapeModel(empty), /Shape collection has no corners/);
  for (const name of ["None", "Other/None", "Corner/", "Corner/A/B", "Corner/___"]) {
    const data = fixture();
    data.collections[0].variables[0].name = name;
    assert.throws(() => buildPulseShapeModel(data), /Invalid (shape variable name|semantic shape identifier)/);
  }
  const invalid = fixture();
  invalid.collections[0].variables[0].valuesByMode[PULSE_SHAPE_MODE_ID].kind = "unknown";
  assert.throws(() => buildPulseShapeModel(invalid), /Invalid shape value/);
});

test("rejects duplicate semantic identifiers independently of input order", () => {
  const data = fixture();
  data.collections[0].variables.push({
    ...structuredClone(data.collections[0].variables[1]),
    id: "duplicate",
    name: "Corner/Extra small"
  });
  const expected = /Duplicate semantic shape identifier extra-small for Corner\/Extra small and Corner\/Extra-small/;
  assert.throws(() => buildPulseShapeModel(data), expected);
  data.collections[0].variables.reverse();
  assert.throws(() => buildPulseShapeModel(data), expected);
});

test("produces deterministic output when inputs and mappings are reordered", () => {
  const data = fixture();
  addTargetCollection(data);
  const expected = buildPulseShapeModel(data, {
    modeMappings: { "target-collection": "target-mode", [PULSE_SHAPE_COLLECTION_ID]: PULSE_SHAPE_MODE_ID }
  });
  const reordered = structuredClone(data);
  reordered.collections.reverse();
  for (const collection of reordered.collections) {
    collection.variables.reverse();
    collection.modes.reverse();
  }
  const result = buildPulseShapeModel(reordered, {
    modeMappings: { [PULSE_SHAPE_COLLECTION_ID]: PULSE_SHAPE_MODE_ID, "target-collection": "target-mode" }
  });
  assert.deepEqual(result, expected);
  assert.equal(JSON.stringify(result), JSON.stringify(expected));
});

test("renders all ten synthetic corners using the production naming convention", () => {
  const model = buildPulseShapeModel(fixture());
  const original = structuredClone(model);
  const result = renderShapeWebCandidate(model, ":root {}");
  assert.equal(result.file, "pulse-shape-candidate.css");
  assert.equal(result.css, [
    ":root {",
    "  --shape-corner-extra-extra-large: 48px;",
    "  --shape-corner-extra-large: 28px;",
    "  --shape-corner-extra-large-increased: 32px;",
    "  --shape-corner-extra-small: 4px;",
    "  --shape-corner-full: 1000px;",
    "  --shape-corner-large: 16px;",
    "  --shape-corner-large-increased: 20px;",
    "  --shape-corner-medium: 12px;",
    "  --shape-corner-none: 0px;",
    "  --shape-corner-small: 8px;",
    "}",
    ""
  ].join("\n"));
  assert.equal(result.declarations.length, 10);
  assert.equal(result.report.comparison.candidateOnlyNames.length, 10);
  assert.deepEqual(model, original);
});

test("renders zero, fractional, and large finite numeric radii", () => {
  const model = buildPulseShapeModel(fixture());
  model.corners.find(({ id }) => id === "small").value = 1.25;
  model.corners.find(({ id }) => id === "large").value = 1e21;
  const { css } = renderShapeWebCandidate(model, ":root {}");
  assert.match(css, /--shape-corner-none: 0px;/);
  assert.match(css, /--shape-corner-small: 1\.25px;/);
  assert.match(css, /--shape-corner-large: 1e\+21px;/);
  assert.match(css, /--shape-corner-full: 1000px;/);
});

test("rejects malformed Web shape models, identifiers, types and values", () => {
  for (const model of [null, {}, { corners: [] }]) {
    assert.throws(() => renderShapeWebCandidate(model, ":root {}"), /Web shape model must contain corners/);
  }
  for (const id of ["", "Extra-small", "bad id", "-small", "small--wide", null]) {
    const model = buildPulseShapeModel(fixture());
    model.corners[0].id = id;
    assert.throws(() => renderShapeWebCandidate(model, ":root {}"), /Invalid Web shape identifier/);
  }
  for (const value of [-1, NaN, Infinity, -Infinity, "4", null, {}]) {
    const model = buildPulseShapeModel(fixture());
    model.corners[0].value = value;
    assert.throws(() => renderShapeWebCandidate(model, ":root {}"), /Invalid Web shape value/);
  }
  const wrongType = buildPulseShapeModel(fixture());
  wrongType.corners[0].resolvedType = "STRING";
  assert.throws(() => renderShapeWebCandidate(wrongType, ":root {}"), /Invalid Web shape value/);
  const duplicate = buildPulseShapeModel(fixture());
  duplicate.corners[0].id = duplicate.corners[1].id;
  assert.throws(() => renderShapeWebCandidate(duplicate, ":root {}"), /Duplicate Web shape declaration/);
  assert.throws(() => renderShapeWebCandidate(buildPulseShapeModel(fixture())), /Shape CSS for comparison must be a string/);
});

test("reports exact, numeric-format, value, and one-sided compatibility differences", () => {
  const candidate = `:root {
    --shape-corner-exact: 4px;
    --shape-corner-format: 12px;
    --shape-corner-different: 20px;
    --shape-corner-unsupported: 1px;
    --shape-corner-candidate-only: 0px;
  }`;
  const production = `:root {
    --shape-corner-exact: 4px;
    --shape-corner-format: 12.0px;
    --shape-corner-different: 21px;
    --shape-corner-unsupported: calc(1px);
    --shape-corner-production-only: 2px
  }`;
  const report = compareShapeCss(candidate, production);
  assert.equal(report.candidateDeclarations, 5);
  assert.equal(report.productionDeclarations, 5);
  assert.deepEqual(report.matchingNames, ["--shape-corner-exact"]);
  assert.deepEqual(report.numericFormatDifferingNames, ["--shape-corner-format"]);
  assert.deepEqual(report.differingNames, ["--shape-corner-different", "--shape-corner-unsupported"]);
  assert.deepEqual(report.candidateOnlyNames, ["--shape-corner-candidate-only"]);
  assert.deepEqual(report.productionOnlyNames, ["--shape-corner-production-only"]);
  assert.throws(() => compareShapeCss(":root { --shape-corner-a: 1px; --shape-corner-a: 2px }", production), /Duplicate CSS declaration/);
  assert.throws(() => compareShapeCss(candidate, ":root { --shape-corner-a: 1px; --shape-corner-a: 2px; }"), /Duplicate CSS declaration/);
});

test("renders deterministic CSS and reports regardless of corner order", () => {
  const model = buildPulseShapeModel(fixture());
  const expected = renderShapeWebCandidate(model, ":root { --shape-corner-full: 1000px; }");
  model.corners.reverse();
  assert.deepEqual(renderShapeWebCandidate(model, ":root { --shape-corner-full: 1000px; }"), expected);
});

test("renders all ten synthetic corners as public Swift CGFloat constants", () => {
  const model = buildPulseShapeModel(fixture());
  const original = structuredClone(model);
  const result = renderShapeIosCandidate(model);
  assert.equal(result.file, "PulseCornerRadius.generated.swift");
  assert.equal(result.swift, [
    "import CoreGraphics",
    "",
    "public enum PulseCornerRadius {",
    "  public static let extraExtraLarge: CGFloat = 48",
    "  public static let extraLarge: CGFloat = 28",
    "  public static let extraLargeIncreased: CGFloat = 32",
    "  public static let extraSmall: CGFloat = 4",
    "  public static let full: CGFloat = 1000",
    "  public static let large: CGFloat = 16",
    "  public static let largeIncreased: CGFloat = 20",
    "  public static let medium: CGFloat = 12",
    "  public static let none: CGFloat = 0",
    "  public static let small: CGFloat = 8",
    "}",
    ""
  ].join("\n"));
  assert.equal(result.report.corners.length, 10);
  assert.deepEqual(model, original);
});

test("preserves Swift shape source identity, mode selections and complete alias provenance", () => {
  const data = fixture();
  addTargetCollection(data);
  const model = buildPulseShapeModel(data, { modeMappings: { "target-collection": "target-mode" } });
  const { report } = renderShapeIosCandidate(model);
  assert.deepEqual(report.source, model.source);
  assert.equal(report.collectionId, model.collectionId);
  assert.equal(report.modeId, model.modeId);
  assert.deepEqual(report.collectionModeSelections, model.collectionModeSelections);
  for (const corner of model.corners) {
    const entry = report.corners.find(({ id }) => id === corner.id);
    assert.equal(entry.variableId, corner.variableId);
    assert.equal(entry.sourceName, corner.name);
    assert.equal(entry.resolvedType, corner.resolvedType);
    assert.equal(entry.value, corner.value);
    assert.deepEqual(entry.aliasChain, corner.aliasChain);
    assert.deepEqual(entry.provenance, corner.provenance);
  }
  const alias = report.corners.find(({ id }) => id === "none");
  assert.deepEqual(alias.aliasChain, ["corner-0", "target"]);
  assert.equal(alias.provenance[1].modeId, "target-mode");
});

test("rejects incomplete Swift shape provenance", () => {
  const missingSource = buildPulseShapeModel(fixture());
  delete missingSource.source;
  assert.throws(() => renderShapeIosCandidate(missingSource), /Invalid iOS shape source provenance/);
  const missingHop = buildPulseShapeModel(fixture());
  missingHop.corners[0].provenance = [];
  assert.throws(() => renderShapeIosCandidate(missingHop), /Invalid iOS shape provenance/);
  const mismatchedHop = buildPulseShapeModel(fixture());
  mismatchedHop.corners[0].provenance[0].variableId = "other";
  assert.throws(() => renderShapeIosCandidate(mismatchedHop), /Invalid iOS shape provenance/);
});

test("rejects malformed, reserved and colliding Swift shape identifiers and invalid values", () => {
  for (const model of [null, {}, { corners: [] }]) {
    assert.throws(() => renderShapeIosCandidate(model), /iOS shape model must contain corners/);
  }
  for (const id of ["", "Extra-small", "bad id", "-small", "small--wide", "2-small", null]) {
    const model = buildPulseShapeModel(fixture());
    model.corners[0].id = id;
    assert.throws(() => renderShapeIosCandidate(model), /Invalid iOS shape identifier/);
  }
  for (const id of ["class", "self", "init"]) {
    const model = buildPulseShapeModel(fixture());
    model.corners[0].id = id;
    assert.throws(() => renderShapeIosCandidate(model), /Reserved iOS shape identifier/);
  }
  for (const value of [-1, NaN, Infinity, -Infinity, "4", null, {}]) {
    const model = buildPulseShapeModel(fixture());
    model.corners[0].value = value;
    assert.throws(() => renderShapeIosCandidate(model), /Invalid iOS shape value/);
  }
  const wrongType = buildPulseShapeModel(fixture());
  wrongType.corners[0].resolvedType = "STRING";
  assert.throws(() => renderShapeIosCandidate(wrongType), /Invalid iOS shape value/);
  const duplicate = buildPulseShapeModel(fixture());
  duplicate.corners[0].id = "extra-small";
  duplicate.corners[1].id = "extrasmall";
  assert.throws(() => renderShapeIosCandidate(duplicate), /Duplicate iOS shape identifier/);
});

test("renders finite fractional and large Swift values and remains deterministic", () => {
  const model = buildPulseShapeModel(fixture());
  model.corners.find(({ id }) => id === "small").value = 1.25;
  model.corners.find(({ id }) => id === "large").value = 1e20;
  model.corners.find(({ id }) => id === "medium").value = Number.MIN_VALUE;
  model.collectionModeSelections["synthetic-extra"] = "synthetic-mode";
  const result = renderShapeIosCandidate(model);
  assert.match(result.swift, /small: CGFloat = 1\.25\n/);
  assert.match(result.swift, /large: CGFloat = 100000000000000000000\.0\n/);
  assert.match(result.swift, /medium: CGFloat = 5e-324\n/);
  model.corners.reverse();
  model.collectionModeSelections = Object.fromEntries(Object.entries(model.collectionModeSelections).reverse());
  assert.deepEqual(renderShapeIosCandidate(model), result);
  assert.equal(JSON.stringify(renderShapeIosCandidate(model)), JSON.stringify(result));
});
