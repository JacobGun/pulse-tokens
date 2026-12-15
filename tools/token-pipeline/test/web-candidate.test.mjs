import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import {
  buildThemeModel,
  hasTokenDiagnostics
} from "../src/core/theme-model.mjs";
import {
  CURRENT_CSS,
  EXPECTED_DRIFT_COUNTS,
  HISTORICAL_INPUT,
  THEME_DEFINITION
} from "../src/config.mjs";
import {
  compareCssDeclarations,
  parseCssDeclarations,
  renderCandidateCss
} from "../src/emitters/web-candidate.mjs";

function buildHistoricalTheme() {
  const rawJson = JSON.parse(fs.readFileSync(HISTORICAL_INPUT, "utf8"));
  return buildThemeModel({
    filePath: HISTORICAL_INPUT,
    ...THEME_DEFINITION,
    rawJson
  });
}

test("parses final declarations without semicolons across CSS rules", () => {
  const parsed = parseCssDeclarations(
    ':root { --example-font: "Example}; Font"; --example-block: { color: red }; --example-color: #fff } [data-theme="dark"] { --other-color: #000; }'
  );
  assert.deepEqual([...parsed], [
    ["--example-font", '"Example}; Font"'],
    ["--example-block", "{ color: red }"],
    ["--example-color", "#fff"],
    ["--other-color", "#000"]
  ]);
});

test("candidate rendering is deterministic and emits 309 declarations", () => {
  const theme = buildHistoricalTheme();
  const first = renderCandidateCss(theme);
  const second = renderCandidateCss(theme);

  assert.equal(hasTokenDiagnostics(theme.diagnostics), false);
  assert.equal(first, second);
  assert.equal(parseCssDeclarations(first).size, 309);
  assert.match(first, /^:root,\n\[data-ascom-theme="pulse-light-default"\]/);
});

test("candidate reports the approved drift baseline without changing current CSS", () => {
  const before = createHash("sha256")
    .update(fs.readFileSync(CURRENT_CSS))
    .digest("hex");
  const candidateCss = renderCandidateCss(buildHistoricalTheme());
  const currentCss = fs.readFileSync(CURRENT_CSS, "utf8");
  const result = compareCssDeclarations(candidateCss, currentCss);
  const after = createHash("sha256")
    .update(fs.readFileSync(CURRENT_CSS))
    .digest("hex");

  for (const [key, expected] of Object.entries(EXPECTED_DRIFT_COUNTS)) {
    assert.equal(result[key], expected, key);
  }
  assert.equal(result.currentDeclarations, 327);
  assert.equal(before, after);
});
