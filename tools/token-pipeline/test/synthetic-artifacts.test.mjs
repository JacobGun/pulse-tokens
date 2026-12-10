import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildSyntheticBundle,
  syntheticFixture,
  verifySyntheticBundle,
  writeSyntheticBundle
} from "../src/figma/synthetic-artifacts.mjs";

function removeOutput(root, bundle) {
  const output = path.join(root, "pulse-synthetic-candidates");
  if (fs.existsSync(output)) {
    for (const name of [...bundle.files.keys(), "manifest.json"]) {
      const file = path.join(output, ...name.split("/"));
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    for (const directory of [
      path.join(output, "android", "values"),
      path.join(output, "android", "values-night"),
      path.join(output, "android"),
      path.join(output, "web"),
      path.join(output, "ios"),
      output
    ]) {
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
    }
  }
  fs.rmdirSync(root);
}

test("rejects missing and invalid synthetic input", () => {
  assert.throws(() => buildSyntheticBundle(null), /Invalid local Figma Variables response/);
  const missing = syntheticFixture();
  delete missing.meta.variables["synthetic-base"].valuesByMode["60796:0"];
  assert.throws(() => buildSyntheticBundle(missing), /lacks its required light mode value/);
  const invalid = syntheticFixture();
  invalid.meta.variables["synthetic-base"].valuesByMode["60796:0"].a = 1.1;
  assert.throws(() => buildSyntheticBundle(invalid), /Invalid COLOR channel a/);
});

test("generates deterministic candidates with a sanitized manifest", () => {
  const bundle = buildSyntheticBundle();
  const repeated = buildSyntheticBundle();
  assert.deepEqual([...bundle.files], [...repeated.files]);
  assert.equal(bundle.files.size, 13);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-synthetic-"));
  try {
    const output = writeSyntheticBundle(bundle, root);
    const manifest = JSON.parse(fs.readFileSync(path.join(output, "manifest.json"), "utf8"));
    assert.deepEqual(Object.keys(manifest), ["schemaVersion", "source", "candidateOnly", "themes", "colorsPerTheme", "files"]);
    assert.equal(manifest.source, "synthetic-test-data");
    assert.equal(manifest.candidateOnly, true);
    assert.equal(manifest.themes.length, 6);
    assert.equal(manifest.files.length, 13);
    for (const [name, content] of bundle.files) {
      assert.equal(fs.readFileSync(path.join(output, ...name.split("/")), "utf8"), content);
    }
    assert.throws(() => writeSyntheticBundle(bundle, root), /EEXIST/);
  } finally {
    removeOutput(root, bundle);
  }
});

test("rejects incomplete output before creating a staging directory", () => {
  const bundle = buildSyntheticBundle();
  bundle.files.delete("ios/PulseColors.generated.swift");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-synthetic-missing-"));
  try {
    assert.throws(() => writeSyntheticBundle(bundle, root), /Incomplete synthetic candidate output/);
    assert.deepEqual(fs.readdirSync(root), []);
  } finally {
    fs.rmdirSync(root);
  }
});

test("rejects inconsistent Web, Android, and Swift colors including alpha", () => {
  for (const [name, before, after] of [
    ["web/pulse-light-candidate.css", "0.07999999821186066", "0.08"],
    ["android/values/colors.generated.xml", "#1400", "#1500"],
    ["ios/PulseColors.generated.swift", "green: 0.12345678901234568", "green: 0.12"]
  ]) {
    const bundle = buildSyntheticBundle();
    const original = bundle.files.get(name);
    const corrupted = original.replace(before, after);
    assert.notEqual(corrupted, original);
    bundle.files.set(name, corrupted);
    assert.throws(() => verifySyntheticBundle(bundle), /Invalid (Web|Android|Swift) (candidate|color)/);
  }
});

test("workflow uploads only after successful tests and generation", () => {
  const workflow = fs.readFileSync(new URL("../../../.github/workflows/synthetic-platform-artifacts.yml", import.meta.url), "utf8");
  const pipeline = workflow.indexOf("npm run tokens:pipeline:test");
  const exporter = workflow.indexOf("node --test tools/figma-variable-exporter/test/exporter-contract.test.mjs");
  const generate = workflow.indexOf("node tools/token-pipeline/src/figma/synthetic-artifacts.mjs");
  const upload = workflow.indexOf("uses: actions/upload-artifact@");
  assert.ok(pipeline >= 0 && pipeline < exporter && exporter < generate && generate < upload);
  assert.doesNotMatch(workflow, /continue-on-error|^\s*if\s*:/m);
  assert.match(workflow, /if-no-files-found: error/);
  assert.match(workflow, /retention-days: 7/);
});
