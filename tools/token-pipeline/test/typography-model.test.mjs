import test from "node:test";
import assert from "node:assert/strict";

import {
  buildPulseTypographyModel,
  createTypographyResolver
} from "../src/figma/typography-model.mjs";
import {
  compareTypographyCss,
  renderTypographyWebCandidate
} from "../src/figma/typography-web-candidate.mjs";

const normalized = {
  collections: [
    {
      id: "typescale",
      modes: [{ id: "baseline" }],
      variables: [
        {
          id: "font-alias",
          resolvedType: "STRING",
          valuesByMode: {
            baseline: {
              kind: "alias",
              targetVariableId: "font-source"
            }
          }
        },
        {
          id: "size",
          resolvedType: "FLOAT",
          valuesByMode: {
            baseline: {
              kind: "literal",
              value: 14
            }
          }
        }
      ]
    },
    {
      id: "font-theme",
      modes: [{ id: "baseline" }],
      variables: [
        {
          id: "font-source",
          resolvedType: "STRING",
          valuesByMode: {
            baseline: {
              kind: "literal",
              value: "Inter"
            }
          }
        }
      ]
    }
  ]
};

test("resolves a FLOAT literal", () => {
  const resolve = createTypographyResolver(normalized);

  assert.deepEqual(resolve("size", "baseline"), {
    value: 14,
    type: "FLOAT",
    chain: ["size"]
  });
});

test("resolves a cross-collection STRING alias", () => {
  const resolve = createTypographyResolver(normalized);

  const result = resolve(
    "font-alias",
    "baseline",
    new Map([["font-theme", "baseline"]])
  );

  assert.deepEqual(result, {
    value: "Inter",
    type: "STRING",
    chain: ["font-alias", "font-source"]
  });
});

test("requires an explicit cross-collection mode", () => {
  const resolve = createTypographyResolver(normalized);

  assert.throws(
    () => resolve("font-alias", "baseline"),
    /Explicit mode mapping required/
  );
});

test("rejects circular typography aliases", () => {
  const circular = structuredClone(normalized);

  circular.collections[0].variables.push({
    id: "cycle-a",
    resolvedType: "STRING",
    valuesByMode: {
      baseline: {
        kind: "alias",
        targetVariableId: "cycle-b"
      }
    }
  });

  circular.collections[0].variables.push({
    id: "cycle-b",
    resolvedType: "STRING",
    valuesByMode: {
      baseline: {
        kind: "alias",
        targetVariableId: "cycle-a"
      }
    }
  });

  const resolve = createTypographyResolver(circular);

  assert.throws(
    () => resolve("cycle-a", "baseline"),
    /Circular typography alias/
  );
});

test("rejects incompatible typography alias types", () => {
  const invalid = structuredClone(normalized);

  const alias = invalid.collections[0].variables.find(
    (variable) => variable.id === "font-alias"
  );

  alias.valuesByMode.baseline.targetVariableId = "size";

  const resolve = createTypographyResolver(invalid);

  assert.throws(
    () => resolve("font-alias", "baseline"),
    /Incompatible typography alias type/
  );
});

test("rejects a missing source variable", () => {
  const resolve = createTypographyResolver(normalized);

  assert.throws(
    () => resolve("missing", "baseline"),
    /Missing source variable missing\./
  );
});

test("rejects a missing alias target", () => {
  const invalid = structuredClone(normalized);
  invalid.collections[0].variables[0].valuesByMode.baseline.targetVariableId = "missing";
  const resolve = createTypographyResolver(invalid);

  assert.throws(
    () => resolve("font-alias", "baseline"),
    /Missing typography alias target missing\./
  );
});

test("rejects a missing mode value", () => {
  const invalid = structuredClone(normalized);
  delete invalid.collections[0].variables[1].valuesByMode.baseline;
  const resolve = createTypographyResolver(invalid);

  assert.throws(
    () => resolve("size", "baseline"),
    /Missing typography value for size\./
  );
});

test("rejects invalid STRING values", () => {
  for (const value of ["", " \t\n", 42]) {
    const invalid = structuredClone(normalized);
    invalid.collections[1].variables[0].valuesByMode.baseline.value = value;
    const resolve = createTypographyResolver(invalid);

    assert.throws(
      () => resolve("font-source", "baseline"),
      /Invalid STRING typography value for font-source\./
    );
  }
});

test("rejects invalid FLOAT values", () => {
  for (const value of [NaN, Infinity, -Infinity, "14"]) {
    const invalid = structuredClone(normalized);
    invalid.collections[0].variables[1].valuesByMode.baseline.value = value;
    const resolve = createTypographyResolver(invalid);

    assert.throws(
      () => resolve("size", "baseline"),
      /Invalid FLOAT typography value for size\./
    );
  }
});

test("rejects unsupported variable types", () => {
  const invalid = structuredClone(normalized);
  invalid.collections[0].variables[1].resolvedType = "COLOR";
  const resolve = createTypographyResolver(invalid);

  assert.throws(
    () => resolve("size", "baseline"),
    /Unsupported typography type COLOR\./
  );
});

test("rejects conflicting source collection mode mappings", () => {
  const resolve = createTypographyResolver(normalized);

  assert.throws(
    () => resolve("size", "baseline", new Map([["typescale", "other"]])),
    /Conflicting source collection mode\./
  );
});

test("rejects invalid mode identifiers", () => {
  const resolve = createTypographyResolver(normalized);

  assert.throws(
    () => resolve("size", "unknown"),
    /Invalid typography mode unknown\./
  );
  assert.throws(
    () => resolve("font-alias", "baseline", new Map([["font-theme", "unknown"]])),
    /Invalid typography mode unknown\./
  );
});

test("rejects invalid mode value kinds", () => {
  const invalid = structuredClone(normalized);
  invalid.collections[0].variables[1].valuesByMode.baseline.kind = "unknown";
  const resolve = createTypographyResolver(invalid);

  assert.throws(
    () => resolve("size", "baseline"),
    /Invalid typography value for size\./
  );
});

function typographyFixture() {
  const typescaleMode = "55064:2";
  const fontMode = "55064:0";
  const literal = (value) => ({ kind: "literal", value });
  const variable = (id, name, resolvedType, value) => ({
    id,
    name,
    resolvedType,
    valuesByMode: { [typescaleMode]: value }
  });

  return {
    source: { provider: "figma", id: "synthetic" },
    collections: [
      {
        id: "VariableCollectionId:55064:15508",
        modes: [{ id: typescaleMode }],
        variables: [
          variable("body-font", "Static/Body Medium/Font", "STRING", {
            kind: "alias",
            targetVariableId: "font-family"
          }),
          variable("body-weight", "Static/Body Medium/Weight", "STRING", literal("Book")),
          variable("body-size", "Static/Body Medium/Size", "FLOAT", literal(14.5)),
          variable("body-tracking", "Static/Body Medium/Tracking", "FLOAT", literal(-0.25)),
          variable("body-line-height", "Static/Body Medium/Line Height", "FLOAT", literal(20))
        ]
      },
      {
        id: "VariableCollectionId:55064:15502",
        modes: [{ id: fontMode }, { id: "other-mode" }],
        variables: [
          {
            id: "font-family",
            name: "Family/Primary",
            resolvedType: "STRING",
            valuesByMode: {
              [fontMode]: literal("Example Sans"),
              "other-mode": literal("Other Font")
            }
          }
        ]
      }
    ]
  };
}

test("builds a complete typography role with values and alias provenance", () => {
  const model = buildPulseTypographyModel(typographyFixture());
  assert.deepEqual(model.source, { provider: "figma", id: "synthetic" });
  assert.equal(model.collectionId, "VariableCollectionId:55064:15508");
  assert.equal(model.modeId, "55064:2");
  assert.deepEqual(model.collectionModeSelections, {
    "VariableCollectionId:55064:15508": "55064:2",
    "VariableCollectionId:55064:15502": "55064:0"
  });
  assert.equal(model.roles.length, 1);
  const { name, id, properties } = model.roles[0];
  assert.equal(name, "Static/Body Medium");
  assert.equal(id, "body-medium");
  assert.deepEqual(properties.font, {
    variableId: "body-font",
    name: "Static/Body Medium/Font",
    resolvedType: "STRING",
    value: "Example Sans",
    aliasChain: ["body-font", "font-family"],
    provenance: [
      {
        variableId: "body-font",
        collectionId: "VariableCollectionId:55064:15508",
        name: "Static/Body Medium/Font",
        resolvedType: "STRING",
        modeId: "55064:2"
      },
      {
        variableId: "font-family",
        collectionId: "VariableCollectionId:55064:15502",
        name: "Family/Primary",
        resolvedType: "STRING",
        modeId: "55064:0"
      }
    ]
  });
  assert.equal(properties.weight.value, "Book");
  assert.equal(properties.size.value, 14.5);
  assert.equal(properties.tracking.value, -0.25);
  assert.equal(properties.lineHeight.value, 20);
  assert.deepEqual(properties.size.aliasChain, ["body-size"]);
  assert.equal(Object.hasOwn(properties, "weightEmphasized"), false);
});

test("includes an optional emphasized weight without converting it", () => {
  const fixture = typographyFixture();
  fixture.collections[0].variables.push({
    id: "body-emphasized",
    name: "Static/Body Medium/Weight-emphasized",
    resolvedType: "STRING",
    valuesByMode: { "55064:2": { kind: "literal", value: "Semi Bold" } }
  });

  const property = buildPulseTypographyModel(fixture).roles[0].properties.weightEmphasized;
  assert.equal(property.value, "Semi Bold");
  assert.deepEqual(property.aliasChain, ["body-emphasized"]);
});

test("rejects every missing required typography property", () => {
  for (const property of ["Font", "Weight", "Size", "Tracking", "Line Height"]) {
    const fixture = typographyFixture();
    fixture.collections[0].variables = fixture.collections[0].variables.filter(
      ({ name }) => name !== `Static/Body Medium/${property}`
    );
    assert.throws(
      () => buildPulseTypographyModel(fixture),
      new RegExp(`Missing typography property ${property} for Static/Body Medium\\.`)
    );
  }
});

test("rejects invalid property types and alias target types", () => {
  for (const [property, type] of [
    ["Font", "FLOAT"],
    ["Weight", "FLOAT"],
    ["Size", "STRING"],
    ["Tracking", "STRING"],
    ["Line Height", "STRING"]
  ]) {
    const fixture = typographyFixture();
    fixture.collections[0].variables.find(({ name }) => name.endsWith(`/${property}`)).resolvedType = type;
    assert.throws(() => buildPulseTypographyModel(fixture), /Invalid typography type/);
  }
  const emphasized = typographyFixture();
  emphasized.collections[0].variables.push({
    id: "emphasized",
    name: "Static/Body Medium/Weight-emphasized",
    resolvedType: "FLOAT",
    valuesByMode: { "55064:2": { kind: "literal", value: 700 } }
  });
  assert.throws(() => buildPulseTypographyModel(emphasized), /Invalid typography type/);

  const target = typographyFixture();
  target.collections[1].variables[0].resolvedType = "FLOAT";
  assert.throws(() => buildPulseTypographyModel(target), /Incompatible typography alias type/);
});

test("rejects duplicate properties and invalid variable names", () => {
  const duplicate = typographyFixture();
  duplicate.collections[0].variables.push({
    ...structuredClone(duplicate.collections[0].variables[0]),
    id: "duplicate-font"
  });
  assert.throws(() => buildPulseTypographyModel(duplicate), /Duplicate typography property Font/);

  for (const name of ["Font", "Static//Font", "Static/Body Medium/Unknown"]) {
    const fixture = typographyFixture();
    fixture.collections[0].variables[0].name = name;
    assert.throws(() => buildPulseTypographyModel(fixture), /Invalid typography variable name/);
  }
});

test("requires the Typescale collection and its Baseline mode", () => {
  const missingCollection = typographyFixture();
  missingCollection.collections.shift();
  assert.throws(() => buildPulseTypographyModel(missingCollection), /Typography collection .* is missing/);

  const missingMode = typographyFixture();
  missingMode.collections[0].modes = [];
  assert.throws(() => buildPulseTypographyModel(missingMode), /Typography mode 55064:2 is missing/);

  const empty = typographyFixture();
  empty.collections[0].variables = [];
  assert.throws(() => buildPulseTypographyModel(empty), /Typography collection has no roles/);
});

test("requires the mapped Font theme Baseline mode for aliases", () => {
  const fixture = typographyFixture();
  fixture.collections[1].modes = [{ id: "other-mode" }];
  assert.throws(() => buildPulseTypographyModel(fixture), /Invalid typography mode 55064:0/);
});

test("normalizes semantic role identifiers while preserving source paths", () => {
  for (const [sourcePath, id] of [
    ["Static/Body Medium", "body-medium"],
    ["Static/Body__Medium", "body-medium"],
    ["Static/Body Medium/Compact", "body-medium-compact"],
    ["Dynamic/Body Medium", "dynamic-body-medium"]
  ]) {
    const fixture = typographyFixture();
    for (const variable of fixture.collections[0].variables) {
      variable.name = variable.name.replace("Static/Body Medium/", `${sourcePath}/`);
    }
    const original = structuredClone(fixture);
    const role = buildPulseTypographyModel(fixture).roles[0];

    assert.equal(role.name, sourcePath);
    assert.equal(role.id, id);
    assert.equal(role.properties.font.name, `${sourcePath}/Font`);
    assert.equal(role.properties.font.provenance[0].name, `${sourcePath}/Font`);
    assert.deepEqual(fixture, original);
  }
});

test("rejects role paths without a usable semantic identifier", () => {
  const fixture = typographyFixture();
  for (const variable of fixture.collections[0].variables) {
    variable.name = variable.name.replace("Static/Body Medium/", "Static/___/");
  }
  assert.throws(
    () => buildPulseTypographyModel(fixture),
    /Invalid semantic typography role identifier for Static\/___/
  );
});

test("rejects normalized semantic role collisions regardless of input order", () => {
  const fixture = typographyFixture();
  fixture.collections[0].variables.push(...fixture.collections[0].variables.map((variable) => ({
    ...structuredClone(variable),
    id: `collision-${variable.id}`,
    name: variable.name.replace("Static/Body Medium/", "Static/Body-Medium/")
  })));
  const expected = /Duplicate semantic typography role identifier body-medium for Static\/Body Medium and Static\/Body-Medium/;

  assert.throws(() => buildPulseTypographyModel(fixture), expected);
  fixture.collections[0].variables.reverse();
  assert.throws(() => buildPulseTypographyModel(fixture), expected);
});

test("produces deterministic roles and properties for reordered inputs", () => {
  const fixture = typographyFixture();
  const secondRole = fixture.collections[0].variables.map((variable) => ({
    ...structuredClone(variable),
    id: `title-${variable.id}`,
    name: variable.name.replace("Static/Body Medium/", "Static/Title Large/")
  }));
  fixture.collections[0].variables.push(...secondRole);
  const original = structuredClone(fixture);
  const expected = buildPulseTypographyModel(fixture);
  const reordered = structuredClone(fixture);
  reordered.collections.reverse();
  for (const collection of reordered.collections) {
    collection.variables.reverse();
    collection.modes.reverse();
  }

  assert.deepEqual(buildPulseTypographyModel(reordered), expected);
  assert.equal(JSON.stringify(buildPulseTypographyModel(reordered)), JSON.stringify(expected));
  assert.deepEqual(expected.roles.map(({ name }) => name), ["Static/Body Medium", "Static/Title Large"]);
  assert.deepEqual(expected.roles.map(({ id }) => id), ["body-medium", "title-large"]);
  assert.deepEqual(fixture, original);
});

function webTypographyModel() {
  const fixture = typographyFixture();
  fixture.collections[1].variables[0].valuesByMode["55064:0"].value = "Inter";
  fixture.collections[0].variables[1].valuesByMode["55064:2"].value = "Regular";
  return buildPulseTypographyModel(fixture);
}

test("renders Web typography using semantic IDs, px and explicit weights", () => {
  const model = webTypographyModel();
  model.roles[0].properties.weightEmphasized = {
    resolvedType: "STRING",
    value: "SemiBold"
  };
  const original = structuredClone(model);
  const result = renderTypographyWebCandidate(model, ":root {}");

  assert.equal(result.file, "pulse-typography-candidate.css");
  assert.equal(result.css, [
    ":root {",
    '  --type-body-medium-font: "Inter";',
    "  --type-body-medium-line-height: 20px;",
    "  --type-body-medium-size: 14.5px;",
    "  --type-body-medium-tracking: -0.25px;",
    "  --type-body-medium-weight: 400;",
    "  --type-body-medium-weight-emphasized: 600;",
    "}",
    ""
  ].join("\n"));
  assert.deepEqual(model, original);
  assert.equal(result.report.comparison.candidateOnlyNames.length, 6);
});

test("converts supported Web typography weights and omits absent emphasized weights", () => {
  for (const [source, expected] of [["Regular", "400"], ["Medium", "500"], ["SemiBold", "600"]]) {
    const model = webTypographyModel();
    model.roles[0].properties.weight.value = source;
    const { css } = renderTypographyWebCandidate(model, ":root {}");
    assert.ok(css.includes(`--type-body-medium-weight: ${expected};`));
    assert.doesNotMatch(css, /weight-emphasized/);
  }
});

test("rejects unsupported Web fonts and weights and invalid model values", () => {
  const wrongFont = webTypographyModel();
  wrongFont.roles[0].properties.font.value = "Another Font";
  assert.throws(() => renderTypographyWebCandidate(wrongFont, ":root {}"), /Unsupported Web typography font/);

  for (const value of ["Bold", "Semi Bold", 400, ""]) {
    const wrongWeight = webTypographyModel();
    wrongWeight.roles[0].properties.weight.value = value;
    assert.throws(() => renderTypographyWebCandidate(wrongWeight, ":root {}"), /Unsupported Web typography weight/);
  }
  const wrongEmphasis = webTypographyModel();
  wrongEmphasis.roles[0].properties.weightEmphasized = { resolvedType: "STRING", value: "Bold" };
  assert.throws(() => renderTypographyWebCandidate(wrongEmphasis, ":root {}"), /Unsupported Web typography weight/);

  for (const [key, value] of [
    ["size", NaN], ["size", -1], ["tracking", Infinity], ["lineHeight", "20"], ["lineHeight", -1]
  ]) {
    const invalid = webTypographyModel();
    invalid.roles[0].properties[key].value = value;
    assert.throws(() => renderTypographyWebCandidate(invalid, ":root {}"), /Invalid Web typography/);
  }
  const missing = webTypographyModel();
  delete missing.roles[0].properties.size;
  assert.throws(() => renderTypographyWebCandidate(missing, ":root {}"), /Missing or invalid Web typography property size/);
});

test("compares Web typography names and separates formatting from value differences", () => {
  const candidate = `:root {
    --type-a-font: "Inter";
    --type-a-weight: 400;
    --type-a-weight-emphasized: 600;
    --type-a-size: 14px;
    --type-a-tracking: -0.25px;
    --type-candidate-only-size: 1px;
  }`;
  const production = `:root {
    --type-a-font: "Inter";
    --type-a-weight: Regular;
    --type-a-weight-emphasized: Medium;
    --type-a-size: 14.0px;
    --type-a-tracking: 0px;
    --type-production-only-size: 2px;
  }`;
  const comparison = compareTypographyCss(candidate, production);
  assert.deepEqual(comparison.matchingNames, ["--type-a-font"]);
  assert.deepEqual(comparison.weightFormatDifferingNames, ["--type-a-weight"]);
  assert.deepEqual(comparison.numericFormatDifferingNames, ["--type-a-size"]);
  assert.deepEqual(comparison.differingNames, ["--type-a-tracking", "--type-a-weight-emphasized"]);
  assert.deepEqual(comparison.candidateOnlyNames, ["--type-candidate-only-size"]);
  assert.deepEqual(comparison.productionOnlyNames, ["--type-production-only-size"]);
  assert.throws(
    () => compareTypographyCss(":root { --type-a-size: 1px; --type-a-size: 2px; }", production),
    /Duplicate CSS declaration/
  );
});

test("compares a final typography declaration with or without a semicolon", () => {
  const withSemicolon = ":root { --type-example-size: 10px; }";
  const withoutSemicolon = ":root { --type-example-size: 10px }";
  for (const [candidate, production] of [
    [withSemicolon, withoutSemicolon],
    [withoutSemicolon, withSemicolon],
    [withSemicolon, withSemicolon]
  ]) {
    const result = compareTypographyCss(candidate, production);
    assert.deepEqual(result.matchingNames, ["--type-example-size"]);
    assert.deepEqual(result.candidateOnlyNames, []);
    assert.deepEqual(result.productionOnlyNames, []);
  }
});

test("compares multiple declarations when the last semicolon is omitted", () => {
  const candidate = ':root { --type-a-font: "Inter"; --type-a-weight: 400; --type-a-size: 10px; }';
  const production = ':root { --type-a-font: "Inter"; --type-a-weight: Regular; --type-a-size: 10px }';
  const result = compareTypographyCss(candidate, production);
  assert.deepEqual(result.matchingNames, ["--type-a-font", "--type-a-size"]);
  assert.deepEqual(result.weightFormatDifferingNames, ["--type-a-weight"]);
  assert.deepEqual(result.differingNames, []);
  assert.deepEqual(result.candidateOnlyNames, []);
  assert.deepEqual(result.productionOnlyNames, []);
});

test("rejects a duplicate final typography declaration without a semicolon", () => {
  assert.throws(
    () => compareTypographyCss(":root { --type-a-size: 1px; --type-a-size: 2px }", ":root {}"),
    /Duplicate CSS declaration/
  );
});

test("renders deterministic Web CSS regardless of role order", () => {
  const model = webTypographyModel();
  const second = structuredClone(model.roles[0]);
  second.id = "title-large";
  second.name = "Synthetic/Title Large";
  model.roles.push(second);
  const first = renderTypographyWebCandidate(model, ":root {}");
  model.roles.reverse();
  assert.deepEqual(renderTypographyWebCandidate(model, ":root {}"), first);

  model.roles[0].id = model.roles[1].id;
  assert.throws(() => renderTypographyWebCandidate(model, ":root {}"), /Duplicate Web typography declaration/);
});