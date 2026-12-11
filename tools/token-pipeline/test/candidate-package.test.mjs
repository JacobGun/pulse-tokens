import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { REPOSITORY_ROOT } from "../src/config.mjs";
import { PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "../src/figma/normalizer.mjs";
import { syntheticFixture } from "../src/figma/synthetic-artifacts.mjs";
import { buildPrivateCandidatePackage, createPrivateCandidatePackage } from "../src/figma/candidate-package.mjs";
import { buildSnapshotCandidates } from "../src/figma/snapshot-candidates.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];
const baseId = "private-variable-base-001";
const aliasId = "private-variable-alias-002";
const hiddenId = "private-variable-hidden-003";
const otherId = "private-variable-other-004";

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixture(crossCollection = false) {
  const response = syntheticFixture();
  const collection = response.meta.variableCollections[PULSE_COLOR_COLLECTION_ID];
  collection.hiddenFromPublishing = false;
  const base = response.meta.variables["synthetic-base"];
  const alias = response.meta.variables["synthetic-alias"];
  const hidden = response.meta.variables["synthetic-transparent"];
  base.id = baseId;
  alias.id = aliasId;
  hidden.id = hiddenId;
  base.hiddenFromPublishing = false;
  alias.hiddenFromPublishing = false;
  hidden.hiddenFromPublishing = true;
  alias.description = "PRIVATE_DESCRIPTION_SENTINEL";
  for (const value of Object.values(alias.valuesByMode)) value.id = baseId;
  response.meta.variables = { [baseId]: base, [aliasId]: alias, [hiddenId]: hidden };
  const configuration = {
    modeMappingsByPulseMode: {},
    requiredRoles: [],
    roleMappings: {},
    validationConfiguration: {
      collections: [{ id: PULSE_COLOR_COLLECTION_ID, modeIds: [...modeIds] }],
      theme: { collectionId: PULSE_COLOR_COLLECTION_ID, lightModeId: modeIds[0], darkModeId: modeIds[3] }
    }
  };
  const dependencies = [baseId];
  if (crossCollection) {
    const otherCollection = "private-collection-other";
    response.meta.variableCollections[otherCollection] = {
      id: otherCollection, key: "private-other-key", name: "Synthetic other",
      hiddenFromPublishing: false, defaultModeId: "synthetic-mode-a",
      modes: [{ modeId: "synthetic-mode-a", name: "A" }, { modeId: "synthetic-mode-b", name: "B" }]
    };
    response.meta.variables[otherId] = {
      id: otherId, key: "private-other-variable-key", name: "Synthetic other",
      variableCollectionId: otherCollection, resolvedType: "COLOR", hiddenFromPublishing: false,
      valuesByMode: {
        "synthetic-mode-a": { r: 0.25, g: 0.2, b: 0.3, a: 0.4 },
        "synthetic-mode-b": { r: 0.75, g: 0.2, b: 0.3, a: 0.4 }
      }
    };
    alias.valuesByMode[modeIds[5]] = { type: "VARIABLE_ALIAS", id: otherId };
    configuration.modeMappingsByPulseMode[modeIds[5]] = { [otherCollection]: "synthetic-mode-a" };
    configuration.validationConfiguration.collections.push({ id: otherCollection, modeIds: ["synthetic-mode-a", "synthetic-mode-b"] });
    dependencies.push(otherId);
  }
  const snapshotBytes = Buffer.from(serializeNormalizedVariables(normalizeLocalVariablesResponse(response)));
  const configurationBytes = Buffer.from(JSON.stringify(configuration));
  const snapshotSha256 = hash(snapshotBytes);
  return {
    snapshotBytes,
    snapshotSha256,
    configurationBytes,
    configurationSha256: hash(configurationBytes),
    configuration,
    allowlist: { schemaVersion: 1, snapshotSha256, outputVariableIds: [aliasId], dependencyVariableIds: dependencies },
    currentCss: ":root {}\n"
  };
}

function temporary(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pulse-package-"));
  const files = [];
  const directories = [];
  t.after(() => {
    for (const file of files.reverse()) if (fs.existsSync(file)) fs.unlinkSync(file);
    for (const directory of directories.reverse()) if (fs.existsSync(directory)) fs.rmdirSync(directory);
    fs.rmdirSync(root);
  });
  return {
    root,
    input(name, bytes) {
      const file = path.join(root, name);
      fs.writeFileSync(file, bytes);
      files.push(file);
      return file;
    },
    output(name, bundle) {
      const output = path.join(root, name);
      directories.push(output, path.join(output, "web"), path.join(output, "android"),
        path.join(output, "android", "values"), path.join(output, "android", "values-night"), path.join(output, "ios"));
      for (const file of [...bundle.files.map(({ path: name }) => name), "manifest.json"]) {
        files.push(path.join(output, ...file.split("/")));
      }
      return output;
    }
  };
}

function fileInputs(workspace, input, outputPath) {
  return {
    snapshotPath: workspace.input("snapshot.json", input.snapshotBytes),
    snapshotSha256: input.snapshotSha256,
    configurationPath: workspace.input("configuration.json", input.configurationBytes),
    configurationSha256: input.configurationSha256,
    allowlist: input.allowlist,
    outputPath
  };
}

test("packages only eligible colors with consistent values across all six themes", () => {
  const input = fixture();
  const bundle = buildPrivateCandidatePackage(input);
  const files = new Map(bundle.files.map(({ path: file, content }) => [file, content]));
  assert.equal(files.size, 13);
  assert.equal([...files.keys()].filter((name) => name.startsWith("web/")).length, 6);
  assert.equal([...files.keys()].filter((name) => name.startsWith("android/")).length, 6);
  assert.equal([...files.keys()].filter((name) => name.startsWith("ios/")).length, 1);
  const modes = [
    ["light", "values", "colors.generated.xml", "", 0],
    ["light-high-contrast", "values", "colors.hc.generated.xml", "hc_", 1],
    ["light-medium-contrast", "values", "colors.mc.generated.xml", "mc_", 2],
    ["dark", "values-night", "colors.generated.xml", "", 3],
    ["dark-high-contrast", "values-night", "colors.hc.generated.xml", "hc_", 4],
    ["dark-medium-contrast", "values-night", "colors.mc.generated.xml", "mc_", 5]
  ];
  for (const [slug, directory, file, prefix, index] of modes) {
    const red = Math.round(index / 10 * 255);
    const css = files.get(`web/pulse-${slug}-candidate.css`);
    const xml = files.get(`android/${directory}/${file}`);
    assert.equal(css, `[data-pulse-figma-mode="${slug}"] {\n  --synthetic-alias: rgba(${red}, 31, 255, 0.07999999821186066);\n}\n`);
    const redHex = red.toString(16).padStart(2, "0").toUpperCase();
    assert.equal(xml, `<?xml version="1.0" encoding="UTF-8"?>\n<resources>\n  <color name="${prefix}synthetic_alias">#14${redHex}1FFF</color>\n</resources>\n`);
  }
  const swift = files.get("ios/PulseColors.generated.swift");
  assert.match(swift, /case syntheticAlias/);
  const themes = ["light", "lightMediumContrast", "lightHighContrast", "dark", "darkMediumContrast", "darkHighContrast"];
  for (const [index, modeIndex] of [0, 2, 1, 3, 5, 4].entries()) {
    assert.ok(swift.includes(`case .${themes[index]}: return PulseRGBA(red: ${modeIndex / 10}, green: 0.12345678901234568, blue: 1, alpha: 0.07999999821186066)`));
  }
  for (const content of files.values()) {
    assert.doesNotMatch(content, /synthetic-base|synthetic-transparent|syntheticBase|syntheticTransparent|synthetic_base|synthetic_transparent/);
    assert.doesNotMatch(content, /private-variable-|PRIVATE_DESCRIPTION_SENTINEL|VariableCollectionId|aliasChain|resolvedColor/);
  }
});

test("produces deterministic output and a sanitized manifest with exact file hashes", () => {
  const input = fixture();
  const bundle = buildPrivateCandidatePackage(input);
  assert.deepEqual(bundle, buildPrivateCandidatePackage(input));
  const manifest = JSON.parse(bundle.manifest);
  assert.deepEqual(Object.keys(manifest), ["schemaVersion", "status", "files"]);
  assert.equal(manifest.status, "candidate");
  assert.equal(manifest.files.length, 13);
  assert.deepEqual(manifest.files.map(({ path: file }) => file), [...bundle.files.map(({ path: file }) => file)].sort());
  for (const entry of manifest.files) {
    const file = bundle.files.find(({ path: name }) => name === entry.path);
    assert.equal(entry.sha256, hash(Buffer.from(file.content, "utf8")));
    assert.deepEqual(Object.keys(entry), ["path", "sha256"]);
  }
  assert.doesNotMatch(bundle.manifest, /private-variable-|VariableCollectionId|snapshot|allowlist|report|configuration|provenance/);
});

test("binds packaging to the exact snapshot and mode configuration", () => {
  const input = fixture(true);
  const first = buildPrivateCandidatePackage(input);
  const changed = structuredClone(input.configuration);
  changed.modeMappingsByPulseMode[modeIds[5]]["private-collection-other"] = "synthetic-mode-b";
  const changedBytes = Buffer.from(JSON.stringify(changed));
  assert.throws(() => buildPrivateCandidatePackage({ ...input, configurationBytes: changedBytes }), /Configuration SHA-256 checksum mismatch/);
  assert.throws(() => buildPrivateCandidatePackage({ ...input, snapshotSha256: "0".repeat(64) }), /Snapshot SHA-256 checksum mismatch/);
  const second = buildPrivateCandidatePackage({ ...input, configurationBytes: changedBytes, configurationSha256: hash(changedBytes) });
  const selectedFile = (bundle) => bundle.files.find(({ path: name }) => name === "web/pulse-dark-medium-contrast-candidate.css").content;
  assert.match(selectedFile(first), /rgba\(64, 51, 77, 0\.4\)/);
  assert.match(selectedFile(second), /rgba\(191, 51, 77, 0\.4\)/);
});

test("rejects empty selections, hidden selections, unlisted dependencies and roles", () => {
  const input = fixture();
  const withAllowlist = (changes) => ({ ...input, allowlist: { ...input.allowlist, ...changes } });
  assert.throws(() => buildPrivateCandidatePackage(withAllowlist({ outputVariableIds: [] })), /at least one eligible output/);
  assert.throws(() => buildPrivateCandidatePackage(withAllowlist({ outputVariableIds: [hiddenId] })), /Publication status must be explicitly false/);
  assert.throws(() => buildPrivateCandidatePackage(withAllowlist({ dependencyVariableIds: [] })), /Alias dependency is missing/);
  const roles = { ...input.configuration, requiredRoles: ["accent"], roleMappings: { accent: aliasId } };
  const bytes = Buffer.from(JSON.stringify(roles));
  assert.throws(() => buildPrivateCandidatePackage({ ...input, configurationBytes: bytes, configurationSha256: hash(bytes) }), /Semantic role publication is not supported/);
  assert.equal(buildSnapshotCandidates(input.snapshotBytes, input.snapshotSha256, input.configuration, input.currentCss).files.length, 16);
});

test("writes a private package exclusively and refuses existing output", (t) => {
  const input = fixture();
  const bundle = buildPrivateCandidatePackage(input);
  const workspace = temporary(t);
  const output = workspace.output("package", bundle);
  const paths = fileInputs(workspace, input, output);
  assert.throws(() => createPrivateCandidatePackage({ ...paths, configurationSha256: "0".repeat(64) }), /Configuration SHA-256 checksum mismatch/);
  assert.equal(fs.existsSync(output), false);
  assert.equal(createPrivateCandidatePackage(paths).outputPath, output);
  for (const file of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...file.path.split("/")), "utf8"), file.content);
  assert.equal(fs.readFileSync(path.join(output, "manifest.json"), "utf8"), bundle.manifest);
  assert.throws(() => createPrivateCandidatePackage(paths), /already exists/);
  for (const file of bundle.files) assert.equal(fs.readFileSync(path.join(output, ...file.path.split("/")), "utf8"), file.content);
  assert.equal(fs.readFileSync(path.join(output, "manifest.json"), "utf8"), bundle.manifest);
});

test("rejects repository paths and junctions without writing", (t) => {
  const input = fixture();
  const workspace = temporary(t);
  const paths = fileInputs(workspace, input, path.join(REPOSITORY_ROOT, "forbidden-candidates"));
  assert.throws(() => createPrivateCandidatePackage(paths), /outside the repository/);
  const target = path.join(workspace.root, "target");
  const link = path.join(workspace.root, "link");
  fs.mkdirSync(target);
  fs.symlinkSync(target, link, "junction");
  try {
    assert.throws(() => createPrivateCandidatePackage({ ...paths, outputPath: path.join(link, "package") }), /symlinks or junctions/);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    fs.unlinkSync(link);
    fs.rmdirSync(target);
  }
});

test("reports partial writes and does not create a manifest after a write failure", (t) => {
  const input = fixture();
  const bundle = buildPrivateCandidatePackage(input);
  const workspace = temporary(t);
  const output = workspace.output("partial", bundle);
  const paths = fileInputs(workspace, input, output);
  const original = fs.writeFileSync;
  try {
    fs.writeFileSync = (...args) => {
      if (typeof args[0] === "string" && args[0].endsWith("manifest.json")) throw new Error("Synthetic write failure");
      return original(...args);
    };
    assert.throws(() => createPrivateCandidatePackage(paths), /incomplete files may remain/);
  } finally {
    fs.writeFileSync = original;
  }
  assert.equal(fs.existsSync(path.join(output, "manifest.json")), false);
  assert.ok(fs.existsSync(path.join(output, ...bundle.files[0].path.split("/"))));
});
