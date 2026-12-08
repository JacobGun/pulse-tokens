import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import {
  DIAGNOSTIC_CATEGORIES,
  buildThemeModel,
  hasTokenDiagnostics
} from "../src/core/theme-model.mjs";
import { loadThemeModels } from "../src/core/style-dictionary-loader.mjs";
import {
  HISTORICAL_INPUT,
  THEME_DEFINITION
} from "../src/config.mjs";
import {
  flattenTokens,
  normalizeTokenName,
  tokenType
} from "../src/core/token-core.mjs";

const expectedHistoricalHash =
  "2C0F1A0260A5B6730D858CBEE6DF49CF3A74E26D256AF79E5944B60094BB4BF8";
const syntheticDirectory = new URL("./fixtures/synthetic/", import.meta.url);

function readSynthetic(name) {
  return JSON.parse(
    fs.readFileSync(new URL(name, syntheticDirectory), "utf8")
  );
}

function canonicalHistoricalHash(text) {
  const normalized = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return createHash("sha256").update(normalized, "utf8").digest("hex").toUpperCase();
}

function buildSyntheticModel(name) {
  return buildThemeModel({
    filePath: name,
    label: "fixture",
    mode: "light",
    contrast: "default",
    rawJson: readSynthetic(name)
  });
}

test("historical Light fixture has the approved SHA-256", () => {
  const text = fs.readFileSync(HISTORICAL_INPUT, "utf8");
  const hash = canonicalHistoricalHash(text);

  assert.equal(hash, expectedHistoricalHash);
});

test("historical hash canonicalization treats LF and CRLF content equally", () => {
  const lfText = "first line\nsecond line\nthird line\n";
  const crlfText = lfText.replace(/\n/g, "\r\n");
  const loneCrText = lfText.replace(/\n/g, "\r");

  assert.equal(canonicalHistoricalHash(crlfText), canonicalHistoricalHash(lfText));
  assert.equal(canonicalHistoricalHash(loneCrText), canonicalHistoricalHash(lfText));
});

test("historical Light fixture has 309 color tokens", () => {
  const [theme] = loadThemeModels([
    { filePath: HISTORICAL_INPUT, ...THEME_DEFINITION }
  ]);

  assert.equal(theme.id, "pulse-light-default");
  assert.equal(theme.tokens.length, 309);
  assert.ok(theme.tokens.every((token) => tokenType(token) === "color"));
});

test("all five historical aliases resolve", () => {
  const raw = JSON.parse(fs.readFileSync(HISTORICAL_INPUT, "utf8"));
  const rawAliases = flattenTokens(raw).filter((token) => {
    const value = token.$value ?? token.value;
    return typeof value === "string" && /^\{[^}]+\}$/.test(value.trim());
  });
  const [theme] = loadThemeModels([
    { filePath: HISTORICAL_INPUT, ...THEME_DEFINITION }
  ]);

  assert.equal(rawAliases.length, 5);
  for (const alias of rawAliases) {
    const normalizedName = normalizeTokenName(alias);
    const resolved = theme.tokens.find(
      (token) => token.normalizedName === normalizedName
    );
    assert.ok(resolved, `Missing model token for ${normalizedName}`);
    assert.doesNotMatch(String(resolved.resolvedValue), /^\{[^}]+\}$/);
  }
  assert.deepEqual(theme.diagnostics.unresolvedReferences, []);
  assert.deepEqual(theme.diagnostics.circularReferences, []);
});

test("historical Light fixture has empty strict diagnostics", () => {
  const [theme] = loadThemeModels([
    { filePath: HISTORICAL_INPUT, ...THEME_DEFINITION }
  ]);

  assert.equal(hasTokenDiagnostics(theme.diagnostics), false);
  for (const category of DIAGNOSTIC_CATEGORIES) {
    assert.deepEqual(theme.diagnostics[category], [], category);
  }
});

test("valid synthetic alias resolves to its source value", () => {
  const theme = buildSyntheticModel("valid.json");

  assert.equal(theme.tokenMap.colors_alias, "#336699");
  assert.deepEqual(theme.diagnostics.unresolvedReferences, []);
  assert.deepEqual(theme.diagnostics.circularReferences, []);
});

test("missing synthetic reference is diagnosed", () => {
  const theme = buildSyntheticModel("missing-reference.json");

  assert.equal(theme.diagnostics.unresolvedReferences.length, 1);
  assert.equal(
    theme.diagnostics.unresolvedReferences[0].reason,
    "missing"
  );
});

test("circular synthetic references are diagnosed", () => {
  const theme = buildSyntheticModel("circular-reference.json");

  assert.ok(theme.diagnostics.circularReferences.length > 0);
  assert.deepEqual(theme.diagnostics.unresolvedReferences, []);
});

test("malformed synthetic color is diagnosed before fallback", () => {
  const theme = buildSyntheticModel("invalid-color.json");

  assert.equal(theme.diagnostics.invalidColors.length, 1);
  assert.equal(theme.diagnostics.invalidColors[0].value, "#12Q");
  assert.equal(theme.tokenMap.colors_invalid, "#000000");
});

test("strict-mode detection flags any diagnostic category", () => {
  const clean = Object.fromEntries(
    DIAGNOSTIC_CATEGORIES.map((category) => [category, []])
  );

  assert.equal(hasTokenDiagnostics(clean), false);
  assert.equal(
    hasTokenDiagnostics({
      ...clean,
      invalidColors: [{ token: "Colors_Invalid", value: "#12Q" }]
    }),
    true
  );
});
