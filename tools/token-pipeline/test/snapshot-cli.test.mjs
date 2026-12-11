import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { REPOSITORY_ROOT } from "../src/config.mjs";
import { createCandidateSnapshot, validateSnapshotOutputPath } from "../src/figma/snapshot-cli.mjs";

function fixture() {
  const definitions = [
    ["VariableCollectionId:55064:15502", ["55064:0", "55064:1"]],
    ["VariableCollectionId:55064:15508", ["55064:2"]],
    ["VariableCollectionId:55064:15586", ["55064:3"]],
    ["VariableCollectionId:60796:13918", ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"]]
  ];
  const variableCollections = {};
  const variables = {};
  for (const [index, [id, modes]] of definitions.entries()) {
    variableCollections[id] = {
      id, key: `synthetic-collection-${index}`, name: `Synthetic collection ${index}`,
      defaultModeId: modes[0], modes: modes.map((modeId) => ({ modeId, name: `Synthetic ${modeId}` }))
    };
    const variableId = `synthetic-base-${index}`;
    variables[variableId] = {
      id: variableId, key: `${variableId}-key`, name: `Synthetic/Base ${index}`,
      variableCollectionId: id, resolvedType: index === 3 ? "COLOR" : "FLOAT",
      valuesByMode: Object.fromEntries(modes.map((modeId) =>
        [modeId, index === 3 ? { r: 0.1, g: 0.2, b: 0.3, a: 0.07999999821186066 } : 1]
      ))
    };
  }
  const colorCollection = definitions[3];
  variables["synthetic-alias"] = {
    id: "synthetic-alias", key: "synthetic-alias-key", name: "Synthetic/Alias",
    variableCollectionId: colorCollection[0], resolvedType: "COLOR",
    valuesByMode: Object.fromEntries(colorCollection[1].map((modeId) =>
      [modeId, { type: "VARIABLE_ALIAS", id: "synthetic-base-3" }]
    ))
  };
  return { status: 200, error: false, meta: { variableCollections, variables } };
}

function temporary(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pulse-snapshot-test-"));
  const files = [];
  const directories = [];
  t.after(() => {
    for (const file of files.reverse()) {
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    for (const directory of directories.reverse()) {
      if (fs.existsSync(directory)) fs.rmdirSync(directory);
    }
    fs.rmdirSync(root);
  });
  return {
    root,
    file(name) {
      const file = path.join(root, name);
      files.push(file);
      return file;
    },
    directory(name) {
      const directory = path.join(root, name);
      fs.mkdirSync(directory);
      directories.push(directory);
      return directory;
    }
  };
}

function writeExport(file, response = fixture()) {
  fs.writeFileSync(file, JSON.stringify(response));
}

test("writes a validated candidate with preserved modes and aliases", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  writeExport(input);
  const result = createCandidateSnapshot(input, output);
  const bytes = fs.readFileSync(output);
  assert.equal(result.outputPath, output);
  assert.equal(result.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.equal(bytes.at(-1), 10);
  const snapshot = JSON.parse(bytes.toString("utf8"));
  assert.equal(snapshot.schemaVersion, 1);
  const collection = snapshot.collections.find(({ id }) => id === "VariableCollectionId:60796:13918");
  assert.equal(collection.modes.length, 6);
  const alias = collection.variables.find(({ id }) => id === "synthetic-alias");
  assert.deepEqual(alias.valuesByMode["60796:0"], { kind: "alias", targetVariableId: "synthetic-base-3" });
  const base = collection.variables.find(({ id }) => id === "synthetic-base-3");
  assert.equal(base.valuesByMode["60796:0"].value.a, 0.07999999821186066);
});

test("produces deterministic bytes and checksum after input reordering", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const reorderedInput = temp.file("reordered.json");
  const first = temp.file("first.json");
  const second = temp.file("second.json");
  const response = fixture();
  const reordered = structuredClone(response);
  reordered.meta.variableCollections = Object.fromEntries(Object.entries(reordered.meta.variableCollections).reverse());
  reordered.meta.variables = Object.fromEntries(Object.entries(reordered.meta.variables).reverse());
  for (const collection of Object.values(reordered.meta.variableCollections)) collection.modes.reverse();
  writeExport(input, response);
  writeExport(reorderedInput, reordered);
  const left = createCandidateSnapshot(input, first);
  const right = createCandidateSnapshot(reorderedInput, second);
  assert.deepEqual(fs.readFileSync(first), fs.readFileSync(second));
  assert.equal(left.sha256, right.sha256);
});

test("rejects missing input and invalid JSON without writing", (t) => {
  const temp = temporary(t);
  const missing = path.join(temp.root, "missing.json");
  const invalid = temp.file("invalid.json");
  const output = temp.file("candidate.json");
  fs.writeFileSync(invalid, "{");
  assert.throws(() => createCandidateSnapshot(missing, output), /ENOENT/);
  assert.throws(() => createCandidateSnapshot(invalid, output), /not valid JSON/);
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(fs.readdirSync(temp.root), ["invalid.json"]);
});

test("rejects missing values and invalid aliases without writing", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  const missing = fixture();
  delete missing.meta.variables["synthetic-base-3"].valuesByMode["60796:0"];
  writeExport(input, missing);
  assert.throws(() => createCandidateSnapshot(input, output), /Export validation failed/);
  const invalidAlias = fixture();
  invalidAlias.meta.variables["synthetic-alias"].valuesByMode["60796:0"].id = "missing-target";
  writeExport(input, invalidAlias);
  assert.throws(() => createCandidateSnapshot(input, output), /Export validation failed/);
  const cycle = fixture();
  cycle.meta.variables["synthetic-base-3"].valuesByMode["60796:0"] = { type: "VARIABLE_ALIAS", id: "synthetic-alias" };
  writeExport(input, cycle);
  assert.throws(() => createCandidateSnapshot(input, output), /Export validation failed/);
  assert.equal(fs.existsSync(output), false);
  assert.deepEqual(fs.readdirSync(temp.root), ["input.json"]);
});

test("rejects non-finite numbers instead of serializing them as null", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  fs.writeFileSync(input, JSON.stringify(fixture()).replace('"55064:0":1', '"55064:0":1e400'));
  assert.throws(() => createCandidateSnapshot(input, output), /non-finite numeric value/);
  assert.equal(fs.existsSync(output), false);
});

test("does not overwrite an existing destination", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  writeExport(input);
  fs.writeFileSync(output, "existing");
  assert.throws(() => createCandidateSnapshot(input, output), /already exists/);
  assert.equal(fs.readFileSync(output, "utf8"), "existing");
});

test("rejects repository paths and other worktree paths", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  writeExport(input);
  const protectedFile = path.join(REPOSITORY_ROOT, "package.json");
  const before = fs.readFileSync(protectedFile);
  assert.throws(() => createCandidateSnapshot(input, protectedFile), /outside the repository/);
  assert.deepEqual(fs.readFileSync(protectedFile), before);
  const worktree = temp.directory("other-worktree");
  const protectedPaths = [{ lexical: worktree, canonical: fs.realpathSync(worktree) }];
  assert.throws(() => validateSnapshotOutputPath(path.join(worktree, "candidate.json"), protectedPaths), /outside the repository/);
});

test("rejects junctions and symlinked input or destination", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  const link = temp.file("linked-directory");
  const target = temp.directory("target");
  writeExport(input);
  fs.symlinkSync(target, link, "junction");
  assert.throws(() => createCandidateSnapshot(input, path.join(link, "candidate.json")), /symlinks or junctions/);
  assert.throws(() => createCandidateSnapshot(input, link), /already exists/);
  const linkedInput = path.join(link, "input.json");
  const targetInput = temp.file(path.join("target", "input.json"));
  fs.writeFileSync(targetInput, JSON.stringify(fixture()));
  assert.throws(() => createCandidateSnapshot(linkedInput, output), /symlinks or junctions/);
  assert.equal(fs.existsSync(output), false);
});

test("cleans up temporary files when writing or linking fails", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  writeExport(input);
  for (const method of ["fsyncSync", "linkSync"]) {
    const original = fs[method];
    try {
      fs[method] = () => { throw new Error(`synthetic ${method} failure`); };
      assert.throws(() => createCandidateSnapshot(input, output), new RegExp(`synthetic ${method} failure`));
    } finally {
      fs[method] = original;
    }
    assert.equal(fs.existsSync(output), false);
    assert.deepEqual(fs.readdirSync(temp.root), ["input.json"]);
  }
});

test("CLI prints only candidate location and checksum, not export metadata", (t) => {
  const temp = temporary(t);
  const input = temp.file("input.json");
  const output = temp.file("candidate.json");
  const invalid = temp.file("invalid.json");
  writeExport(input);
  const cli = path.join(REPOSITORY_ROOT, "tools", "token-pipeline", "src", "figma", "snapshot-cli.mjs");
  const success = spawnSync(process.execPath, [cli, input, output], { encoding: "utf8" });
  assert.equal(success.status, 0, success.stderr);
  assert.match(success.stdout, /Candidate snapshot only; not approved for release/);
  assert.match(success.stdout, /SHA-256: [0-9a-f]{64}/);
  assert.doesNotMatch(success.stdout + success.stderr, /synthetic-base|VariableCollectionId|0\.079999/);
  const bad = fixture();
  bad.meta.variables["synthetic-alias"].valuesByMode["60796:0"].id = "private-variable-id";
  writeExport(invalid, bad);
  const failure = spawnSync(process.execPath, [cli, invalid, path.join(temp.root, "unused.json")], { encoding: "utf8" });
  assert.notEqual(failure.status, 0);
  assert.match(failure.stderr, /Export validation failed/);
  assert.doesNotMatch(failure.stderr, /private-variable-id|synthetic-alias/);
});
