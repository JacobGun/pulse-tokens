import test from "node:test";
import assert from "node:assert/strict";

import { buildPulseColorModel } from "../src/figma/color-model.mjs";
import { renderIosXcassetsCandidate } from "../src/figma/ios-xcassets-candidate.mjs";
import { normalizeLocalVariablesResponse } from "../src/figma/normalizer.mjs";
import { syntheticFixture } from "../src/figma/synthetic-artifacts.mjs";

function fixture(response = syntheticFixture()) {
  return buildPulseColorModel(normalizeLocalVariablesResponse(response), {
    requiredRoles: ["primary"],
    roleMappings: { primary: "synthetic-alias" }
  });
}

function theme(model, modeId) {
  return model.themes.find((entry) => entry.modeId === modeId);
}

function token(model, modeId, id = "synthetic-base") {
  return theme(model, modeId).colors.find(({ variableId }) => variableId === id);
}

function files(result) {
  return new Map(result.files.map(({ path, content }) => [path, content]));
}

test("renders valid catalog structure with paired light and dark sRGB components", () => {
  const model = fixture();
  const original = structuredClone(model);
  const result = renderIosXcassetsCandidate(model);
  const output = files(result);
  assert.deepEqual(result.files.map(({ path }) => path), [
    "PulseColors.xcassets/Contents.json",
    "PulseColors.xcassets/primary.colorset/Contents.json",
    "PulseColors.xcassets/syntheticAlias.colorset/Contents.json",
    "PulseColors.xcassets/syntheticBase.colorset/Contents.json",
    "PulseColors.xcassets/syntheticTransparent.colorset/Contents.json"
  ]);
  assert.deepEqual(JSON.parse(output.get("PulseColors.xcassets/Contents.json")), {
    info: { author: "xcode", version: 1 }
  });
  const contents = JSON.parse(output.get("PulseColors.xcassets/syntheticBase.colorset/Contents.json"));
  assert.deepEqual(contents, {
    colors: [
      {
        idiom: "universal",
        color: {
          "color-space": "srgb",
          components: { red: "0.0", green: "0.12345678901234568", blue: "1.0", alpha: "0.07999999821186066" }
        }
      },
      {
        idiom: "universal",
        appearances: [{ appearance: "luminosity", value: "dark" }],
        color: {
          "color-space": "srgb",
          components: { red: "0.3", green: "0.12345678901234568", blue: "1.0", alpha: "0.07999999821186066" }
        }
      }
    ],
    info: { author: "xcode", version: 1 }
  });
  const transparent = JSON.parse(output.get("PulseColors.xcassets/syntheticTransparent.colorset/Contents.json"));
  assert.equal(transparent.colors[0].color.components.alpha, "0.0");
  assert.equal(transparent.colors[1].color.components.alpha, "0.0");
  for (const { content } of result.files) assert.ok(content.endsWith("\n"));
  assert.deepEqual(model, original);
});

test("retains role mapping, identity, per-mode alias chains and provenance", () => {
  const model = fixture();
  const result = renderIosXcassetsCandidate(model);
  const output = files(result);
  assert.equal(
    output.get("PulseColors.xcassets/primary.colorset/Contents.json"),
    output.get("PulseColors.xcassets/syntheticAlias.colorset/Contents.json")
  );
  assert.deepEqual(result.report.source, model.source);
  const role = result.report.assets.find(({ assetName }) => assetName === "primary");
  assert.equal(role.role, "primary");
  assert.equal(role.variableId, "synthetic-alias");
  assert.equal(role.sourceName, "Synthetic/Alias");
  for (const [index, modeId] of ["60796:0", "60796:3"].entries()) {
    const source = token(model, modeId, "synthetic-alias");
    assert.equal(role.appearances[index].modeId, modeId);
    assert.deepEqual(role.appearances[index].aliasChain, ["synthetic-alias", "synthetic-base"]);
    assert.deepEqual(role.appearances[index].provenance, source.provenance);
    assert.deepEqual(role.appearances[index].resolvedColor, source.color);
    assert.deepEqual(role.appearances[index].collectionModeSelections, theme(model, modeId).collectionModeSelections);
  }
});

test("normalizes percent signs while preserving source names and provenance", () => {
  const response = syntheticFixture();
  response.meta.variables["synthetic-base"].name = "Synthetic/Tint 37%";
  const model = fixture(response);
  const result = renderIosXcassetsCandidate(model);
  assert.ok(files(result).has("PulseColors.xcassets/syntheticTint37.colorset/Contents.json"));
  const asset = result.report.assets.find(({ assetName }) => assetName === "syntheticTint37");
  assert.equal(asset.sourceName, "Synthetic/Tint 37%");
  for (const [index, modeId] of ["60796:0", "60796:3"].entries()) {
    assert.deepEqual(asset.appearances[index].provenance, token(model, modeId).provenance);
    assert.equal(asset.appearances[index].provenance[0].name, "Synthetic/Tint 37%");
  }
});

test("rejects percent names that collide after case-insensitive normalization", () => {
  const response = syntheticFixture();
  response.meta.variables["synthetic-base"].name = "Synthetic/Percent50%";
  response.meta.variables["synthetic-alias"].name = "synthetic/percent/50";
  assert.throws(() => renderIosXcassetsCandidate(fixture(response)), /Duplicate XCAssets asset name/);
});

test("preserves very small decimal components without exponential or hexadecimal formatting", () => {
  const model = fixture();
  token(model, "60796:0").color.r = Number.MIN_VALUE;
  token(model, "60796:3").color.a = 0.0000001;
  const output = files(renderIosXcassetsCandidate(model));
  const content = JSON.parse(output.get("PulseColors.xcassets/syntheticBase.colorset/Contents.json"));
  const light = content.colors[0].color.components.red;
  const darkAlpha = content.colors[1].color.components.alpha;
  assert.match(light, /^0\.0+5$/);
  assert.equal(Number(light), Number.MIN_VALUE);
  assert.equal(darkAlpha, "0.0000001");
});

test("requires unique default themes and complete, consistent light and dark token identities", () => {
  const missingTheme = fixture();
  missingTheme.themes = missingTheme.themes.filter(({ modeId }) => modeId !== "60796:3");
  assert.throws(() => renderIosXcassetsCandidate(missingTheme), /Missing or ambiguous XCAssets dark default theme/);
  const duplicateTheme = fixture();
  duplicateTheme.themes.push(structuredClone(theme(duplicateTheme, "60796:0")));
  assert.throws(() => renderIosXcassetsCandidate(duplicateTheme), /Missing or ambiguous XCAssets light default theme/);
  const missingColor = fixture();
  theme(missingColor, "60796:3").colors.pop();
  assert.throws(() => renderIosXcassetsCandidate(missingColor), /light and dark colors must be complete/);
  const changedIdentity = fixture();
  token(changedIdentity, "60796:3").name = "Synthetic/Other";
  assert.throws(() => renderIosXcassetsCandidate(changedIdentity), /Missing or inconsistent XCAssets dark color/);
  const duplicateId = fixture();
  theme(duplicateId, "60796:0").colors.push(structuredClone(token(duplicateId, "60796:0")));
  assert.throws(() => renderIosXcassetsCandidate(duplicateId), /duplicate XCAssets light color identity/);
});

test("rejects invalid and missing RGBA components", () => {
  for (const [modeId, channel, value] of [
    ["60796:0", "r", -0.01],
    ["60796:3", "g", 1.01],
    ["60796:0", "b", NaN],
    ["60796:3", "a", Infinity],
    ["60796:0", "a", "0.5"]
  ]) {
    const model = fixture();
    token(model, modeId).color[channel] = value;
    assert.throws(() => renderIosXcassetsCandidate(model), /Invalid COLOR channel/);
  }
  const missing = fixture();
  delete token(missing, "60796:0").color.a;
  assert.throws(() => renderIosXcassetsCandidate(missing), /Missing XCAssets alpha component/);
});

test("rejects missing, inconsistent, and unknown semantic role mappings", () => {
  for (const change of [
    (model) => { delete theme(model, "60796:3").roles.primary; },
    (model) => { theme(model, "60796:0").roles.primary = ""; },
    (model) => { theme(model, "60796:3").roles.primary = "synthetic-base"; },
    (model) => {
      theme(model, "60796:0").roles.primary = "missing";
      theme(model, "60796:3").roles.primary = "missing";
    },
    (model) => { delete theme(model, "60796:0").roles; }
  ]) {
    const model = fixture();
    change(model);
    assert.throws(() => renderIosXcassetsCandidate(model), /(?:semantic role mapping|Invalid XCAssets light theme)/);
  }
  const noRoles = fixture();
  theme(noRoles, "60796:0").roles = {};
  theme(noRoles, "60796:3").roles = {};
  assert.equal(renderIosXcassetsCandidate(noRoles).report.assets.length, 3);
});

test("rejects unsafe names, duplicate asset names and case-insensitive collisions", () => {
  for (const name of ["", "___", "---", "  ", "../Escape", "../%Escape", "Safe/%../../Escape", "folder\\escape", "bad:name", "a//b", "123", "CON", "a".repeat(247)]) {
    const model = fixture();
    token(model, "60796:0").name = name;
    token(model, "60796:3").name = name;
    assert.throws(() => renderIosXcassetsCandidate(model), /Invalid (?:or unsafe )?XCAssets/);
  }
  const collision = fixture();
  for (const modeId of ["60796:0", "60796:3"]) {
    token(collision, modeId, "synthetic-base").name = "FooURL";
    token(collision, modeId, "synthetic-alias").name = "foo/Url";
  }
  assert.throws(() => renderIosXcassetsCandidate(collision), /Duplicate XCAssets asset name/);
  const roleCollision = fixture();
  for (const modeId of ["60796:0", "60796:3"]) {
    theme(roleCollision, modeId).roles = { syntheticBase: "synthetic-alias" };
  }
  assert.throws(() => renderIosXcassetsCandidate(roleCollision), /Duplicate XCAssets asset name/);
});

test("returns deterministic paths, JSON and provenance regardless of model order", () => {
  const model = fixture();
  for (const modeId of ["60796:0", "60796:3"]) {
    theme(model, modeId).collectionModeSelections["synthetic-extra"] = "synthetic-mode";
  }
  const expected = renderIosXcassetsCandidate(model);
  const reordered = structuredClone(model);
  reordered.themes.reverse();
  for (const entry of reordered.themes) {
    entry.colors.reverse();
    entry.collectionModeSelections = Object.fromEntries(Object.entries(entry.collectionModeSelections).reverse());
  }
  assert.deepEqual(renderIosXcassetsCandidate(reordered), expected);
  assert.equal(JSON.stringify(renderIosXcassetsCandidate(reordered)), JSON.stringify(expected));
});
