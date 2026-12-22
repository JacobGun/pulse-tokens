import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { PULSE_COLOR_COLLECTION_ID } from "../src/figma/color-model.mjs";
import { toKebabCase } from "../src/core/token-core.mjs";
import { normalizeLocalVariablesResponse, serializeNormalizedVariables } from "../src/figma/normalizer.mjs";
import { prepareEligibleSnapshot } from "../src/figma/publication-eligibility.mjs";
import { syntheticFixture } from "../src/figma/synthetic-artifacts.mjs";
import {
  RC3_POLICY, validateRc3WebDarkAllowlist, validateRc3WebDarkAllowlistBytes,
  validateWebDarkAllowlist, validateWebDarkAllowlistBytes
} from "../src/figma/web-dark-allowlist.mjs";
import {
  generateRc3WebDarkCss, generateRc3WebDarkCssBytes, generateWebDarkCss, generateWebDarkCssBytes
} from "../src/figma/web-dark-css.mjs";
import { parseStylesheet } from "./helpers/production-css-parser.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];
const darkValues = [
  "--synthetic-alias\trgba(77, 31, 255, 0.07999999821186066)\n",
  "--synthetic-base\trgba(77, 31, 255, 0.07999999821186066)\n",
  "--synthetic-transparent\trgba(255, 0, 0, 0)\n"
].join("");

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function fixture() {
  const response = syntheticFixture();
  response.meta.variableCollections[PULSE_COLOR_COLLECTION_ID].hiddenFromPublishing = false;
  for (const variable of Object.values(response.meta.variables)) variable.hiddenFromPublishing = false;
  const snapshot = normalizeLocalVariablesResponse(response);
  const snapshotBytes = Buffer.from(serializeNormalizedVariables(snapshot));
  const configurationBytes = Buffer.from(JSON.stringify({
    modeMappingsByPulseMode: {},
    requiredRoles: [],
    roleMappings: {},
    includeIosXcassets: true,
    validationConfiguration: {
      collections: [{ id: PULSE_COLOR_COLLECTION_ID, modeIds }],
      theme: { collectionId: PULSE_COLOR_COLLECTION_ID, lightModeId: modeIds[0], darkModeId: modeIds[3] }
    }
  }));
  const contractBytes = Buffer.from("--synthetic-alias\n--synthetic-base\n--synthetic-transparent\n");
  const allowlist = {
    schemaVersion: 1,
    snapshotSha256: hash(snapshotBytes),
    outputVariableIds: ["synthetic-alias", "synthetic-base", "synthetic-transparent"],
    dependencyVariableIds: []
  };
  const allowlistBytes = Buffer.from(JSON.stringify(allowlist));
  return {
    inputs: { snapshotBytes, configurationBytes, contractBytes, allowlistBytes },
    policy: {
      snapshotSha256: hash(snapshotBytes),
      configurationSha256: hash(configurationBytes),
      contractSha256: hash(contractBytes),
      allowlistSha256: hash(allowlistBytes),
      darkValuesSha256: hash(darkValues),
      tokenCount: 3
    }
  };
}

function replaceSnapshot(input, mutate) {
  const snapshot = JSON.parse(input.inputs.snapshotBytes);
  mutate(snapshot);
  input.inputs.snapshotBytes = Buffer.from(JSON.stringify(snapshot));
  input.policy.snapshotSha256 = hash(input.inputs.snapshotBytes);
  const allowlist = JSON.parse(input.inputs.allowlistBytes);
  allowlist.snapshotSha256 = input.policy.snapshotSha256;
  input.inputs.allowlistBytes = Buffer.from(JSON.stringify(allowlist));
  input.policy.allowlistSha256 = hash(input.inputs.allowlistBytes);
}

function variable(snapshot, id) {
  return snapshot.collections.flatMap((collection) => collection.variables).find((entry) => entry.id === id);
}

function sentinelFixture() {
  const input = fixture();
  replaceSnapshot(input, (snapshot) => {
    variable(snapshot, "synthetic-base").id = "PRIVATE_SENTINEL";
    for (const value of Object.values(variable(snapshot, "synthetic-alias").valuesByMode)) {
      value.targetVariableId = "PRIVATE_SENTINEL";
    }
  });
  const allowlist = JSON.parse(input.inputs.allowlistBytes);
  allowlist.outputVariableIds = allowlist.outputVariableIds.map((id) =>
    id === "synthetic-base" ? "PRIVATE_SENTINEL" : id
  );
  input.inputs.allowlistBytes = Buffer.from(JSON.stringify(allowlist));
  input.policy.allowlistSha256 = hash(input.inputs.allowlistBytes);
  return input;
}

function writeSyntheticInputs(t, inputs) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), "pulse-dark-"));
  const files = Object.fromEntries([
    ["snapshot", inputs.snapshotBytes],
    ["configuration", inputs.configurationBytes],
    ["contract", inputs.contractBytes],
    ["allowlist", inputs.allowlistBytes]
  ].map(([label, bytes]) => {
    const file = path.join(root, `${label}.json`);
    fs.writeFileSync(file, bytes);
    return [label, file];
  }));
  t.after(() => {
    for (const file of Object.values(files)) fs.unlinkSync(file);
    fs.rmdirSync(root);
  });
  return { root, files };
}

function runSyntheticCli(root, files, policy) {
  const validatorUrl = new URL("../src/figma/web-dark-allowlist.mjs", import.meta.url).href;
  const replacement = `export const RC3_POLICY = Object.freeze(${JSON.stringify(policy)});`;
  // Substitute only the policy in this child process; the production CLI and validation remain unchanged.
  const loader = `
    import { registerHooks } from "node:module";
    const target = ${JSON.stringify(validatorUrl)};
    const replacement = ${JSON.stringify(replacement)};
    registerHooks({
      load(url, context, nextLoad) {
        const result = nextLoad(url, context);
        if (url !== target) return result;
        const source = result.source.toString();
        const pattern = /export const RC3_POLICY = Object\\.freeze\\(\\{[\\s\\S]*?\\r?\\n\\}\\);/;
        if (!pattern.test(source)) throw new Error("Cannot substitute synthetic test policy.");
        return { ...result, source: source.replace(pattern, replacement) };
      }
    });
  `;
  const preload = `data:text/javascript;base64,${Buffer.from(loader).toString("base64")}`;
  const script = fileURLToPath(new URL("../src/figma/web-dark-css.mjs", import.meta.url));
  return spawnSync(process.execPath, [
    "--import", preload, script, files.snapshot, files.configuration, files.contract, files.allowlist
  ], { cwd: root, encoding: "utf8" });
}

function darkDeclarations(css) {
  const rules = parseStylesheet(css, "generated Dark CSS");
  assert.equal(rules.length, 1);
  assert.deepStrictEqual(rules[0].selectors, ['[data-pulse-figma-mode="dark"]']);
  return rules[0].declarations;
}

function expectSanitized(run, pattern) {
  assert.throws(run, (error) => {
    assert.match(error.message, pattern);
    assert.doesNotMatch(`${error.message}\n${error.stack}`, /PRIVATE_SENTINEL/);
    return true;
  });
}

function expectSyntheticEligibilityCause({ inputs, policy }, expected) {
  const configuration = JSON.parse(inputs.configurationBytes);
  delete configuration.includeIosXcassets;
  assert.throws(() => prepareEligibleSnapshot(
    inputs.snapshotBytes, policy.snapshotSha256, configuration, JSON.parse(inputs.allowlistBytes)
  ), (error) => {
    assert.equal(error.cause?.message, expected);
    return true;
  });
}

test("RC.3 policy pins the reviewed input and Dark value digests", () => {
  const contract = fs.readFileSync(new URL("../contracts/web-dark-rc3.txt", import.meta.url));
  assert.ok(Object.isFrozen(RC3_POLICY));
  assert.deepStrictEqual(RC3_POLICY, {
    snapshotSha256: "c4d6f13aa181b26fb48360050b33da9b71a61bd3365c6eabe6552a87f7530972",
    configurationSha256: "281eac3f1198dc7c885821355306eb1fb761e700f7519eece2cc2045a26813a1",
    contractSha256: hash(contract),
    allowlistSha256: "61ed41a41ab25c7dc9588d94f211d699313f23890ca371b4b87500d9bcde6147",
    darkValuesSha256: "869b57fbe474ca534e44e1d27343ee2a0fe33d8b5813029d752075b6130a9188",
    tokenCount: 326
  });
  assert.equal(hash(contract), "c28fc306afb3cdba182b9e3fe86721670876411001a063d700c06e273dbebd5c");
});

test("RC.3 wrapper rejects synthetic inputs against its pinned policy", () => {
  const { inputs } = fixture();
  expectSanitized(() => validateRc3WebDarkAllowlistBytes(inputs), /^Snapshot checksum mismatch\.$/);
});

const privateSnapshot = process.env.PULSE_RC3_TEST_SNAPSHOT;
const privateConfiguration = process.env.PULSE_RC3_TEST_CONFIGURATION;
test("RC.3 wrapper validates approved private inputs in memory", {
  skip: !privateSnapshot && !privateConfiguration ? "approved private inputs not supplied" : false
}, () => {
  assert.ok(privateSnapshot && privateConfiguration, "Both private input paths are required.");
  const snapshotBytes = fs.readFileSync(privateSnapshot);
  const configurationBytes = fs.readFileSync(privateConfiguration);
  const contractBytes = fs.readFileSync(new URL("../contracts/web-dark-rc3.txt", import.meta.url));
  assert.equal(hash(snapshotBytes), RC3_POLICY.snapshotSha256, "Snapshot checksum mismatch.");
  assert.equal(hash(configurationBytes), RC3_POLICY.configurationSha256, "Configuration checksum mismatch.");
  const collection = JSON.parse(snapshotBytes).collections.find(({ id }) => id === PULSE_COLOR_COLLECTION_ID);
  assert.ok(collection, "Approved color collection is missing.");
  const names = contractBytes.toString("utf8").trimEnd().split("\n");
  const ids = names.map((name) => {
    const matches = collection.variables.filter((variable) =>
      variable.resolvedType === "COLOR" && `--${toKebabCase(variable.name)}` === name
    );
    assert.equal(matches.length, 1, "A contract name does not resolve uniquely.");
    return matches[0].id;
  }).sort();
  const allowlistBytes = Buffer.from(`${JSON.stringify({
    schemaVersion: 1,
    snapshotSha256: RC3_POLICY.snapshotSha256,
    outputVariableIds: ids,
    dependencyVariableIds: []
  }, null, 2)}\n`);
  const inputs = {
    snapshotBytes, configurationBytes, contractBytes, allowlistBytes
  };
  assert.deepStrictEqual(validateRc3WebDarkAllowlistBytes(inputs),
    { assessment: "eligibility-only", tokenCount: 326, themeCount: 6 });
  const css = generateRc3WebDarkCssBytes(inputs);
  assert.equal(hash(css), hash(generateRc3WebDarkCssBytes(inputs)));
  const declarations = darkDeclarations(css);
  assert.deepStrictEqual(declarations.map(({ name }) => name), names);
  assert.equal(hash(declarations.map(({ name, value }) => `${name}\t${value}\n`).join("")),
    RC3_POLICY.darkValuesSha256);
  assert.ok(!declarations.some(({ name }) => name === "--neutral-85"));
  assert.ok(ids.every((id) => !css.includes(id)), "CSS contains a private variable ID.");
  if (process.env.PULSE_RC3_TEST_CANDIDATE) {
    const candidate = fs.readFileSync(process.env.PULSE_RC3_TEST_CANDIDATE);
    assert.equal(hash(candidate), "9297154d4ebeb3045b8381f8f5ef2c18fdf9d81997add808c6a06beed7d3e440");
    const candidateValues = new Map(darkDeclarations(candidate.toString("utf8"))
      .map(({ name, value }) => [name, value]));
    assert.equal(candidateValues.size, 350);
    assert.equal([...candidateValues.keys()].filter((name) => !names.includes(name)).length, 24);
    for (const { name, value } of declarations) assert.equal(value, candidateValues.get(name));
  }
});

test("validates a synthetic snapshot-bound selection across all six themes", () => {
  const { inputs, policy } = fixture();
  assert.deepEqual(validateWebDarkAllowlistBytes(inputs, policy), {
    assessment: "eligibility-only", tokenCount: 3, themeCount: 6
  });
});

const expectedSyntheticCss = [
  '[data-pulse-figma-mode="dark"] {',
  "  --synthetic-alias: rgba(77, 31, 255, 0.07999999821186066);",
  "  --synthetic-base: rgba(77, 31, 255, 0.07999999821186066);",
  "  --synthetic-transparent: rgba(255, 0, 0, 0);",
  "}",
  ""
].join("\n");

test("generates deterministic filtered Dark CSS without changing Light", () => {
  const input = fixture();
  const lightPath = new URL("../../../packages/tokens/src/pulse-light.css", import.meta.url);
  const light = fs.readFileSync(lightPath);
  assert.equal(generateWebDarkCssBytes(input.inputs, input.policy), expectedSyntheticCss);
  replaceSnapshot(input, (snapshot) => {
    const collection = snapshot.collections.find((entry) => entry.id === PULSE_COLOR_COLLECTION_ID);
    for (const [id, name] of [["synthetic-deferred", "Chart/Colors/Deferred"], ["synthetic-neutral", "Neutral/85"]]) {
      const extra = structuredClone(variable(snapshot, "synthetic-base"));
      extra.id = id;
      extra.key = `${id}-key`;
      extra.name = name;
      collection.variables.push(extra);
    }
    collection.variables.reverse();
  });
  assert.equal(generateWebDarkCssBytes(input.inputs, input.policy), expectedSyntheticCss);
  assert.deepStrictEqual(fs.readFileSync(lightPath), light);
});

test("generates Dark CSS without leaking selected private IDs", () => {
  const input = sentinelFixture();
  const css = generateWebDarkCssBytes(input.inputs, input.policy);
  assert.equal(css, expectedSyntheticCss);
  assert.doesNotMatch(css, /PRIVATE_SENTINEL/);
});

test("Dark CSS CLI generates deterministic filtered CSS from synthetic inputs", (t) => {
  const { inputs, policy } = sentinelFixture();
  const { root, files } = writeSyntheticInputs(t, inputs);
  const initialFiles = fs.readdirSync(root).sort();
  const originalHashes = Object.values(files).map((file) => hash(fs.readFileSync(file)));
  const expectedDeclarations = [
    { name: "--synthetic-alias", value: "rgba(77, 31, 255, 0.07999999821186066)" },
    { name: "--synthetic-base", value: "rgba(77, 31, 255, 0.07999999821186066)" },
    { name: "--synthetic-transparent", value: "rgba(255, 0, 0, 0)" }
  ];
  for (let run = 0; run < 2; run += 1) {
    const result = runSyntheticCli(root, files, policy);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(result.stdout, expectedSyntheticCss);
    assert.deepStrictEqual(darkDeclarations(result.stdout), expectedDeclarations);
    assert.doesNotMatch(result.stdout, /PRIVATE_SENTINEL/);
    assert.deepStrictEqual(fs.readdirSync(root).sort(), initialFiles);
    assert.deepStrictEqual(Object.values(files).map((file) => hash(fs.readFileSync(file))), originalHashes);
  }
});

test("production Dark CSS CLI rejects synthetic inputs against the RC.3 pins", (t) => {
  const { inputs } = sentinelFixture();
  const { root, files } = writeSyntheticInputs(t, inputs);
  const script = fileURLToPath(new URL("../src/figma/web-dark-css.mjs", import.meta.url));
  const result = spawnSync(process.execPath, [
    script, files.snapshot, files.configuration, files.contract, files.allowlist
  ], { cwd: root, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "Web Dark CSS generation failed: Snapshot checksum mismatch.");
  assert.doesNotMatch(result.stderr, /PRIVATE_SENTINEL/);
});

test("Dark CSS CLI rejects changed synthetic inputs at the intended stage", (t) => {
  const { inputs, policy } = sentinelFixture();
  const { root, files } = writeSyntheticInputs(t, inputs);
  for (const [label, field, expected] of [
    ["snapshot", "snapshotBytes", "Snapshot checksum mismatch."],
    ["configuration", "configurationBytes", "Configuration checksum mismatch."],
    ["contract", "contractBytes", "Contract checksum mismatch."],
    ["allowlist", "allowlistBytes", "Allowlist checksum mismatch."]
  ]) {
    fs.writeFileSync(files[label], Buffer.concat([inputs[field], Buffer.from(" ")]));
    const result = runSyntheticCli(root, files, policy);
    fs.writeFileSync(files[label], inputs[field]);
    assert.equal(result.status, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.trim(), `Web Dark CSS generation failed: ${expected}`);
    assert.doesNotMatch(result.stderr, /PRIVATE_SENTINEL/);
  }
  const changed = sentinelFixture();
  replaceSnapshot(changed, (snapshot) => {
    variable(snapshot, "PRIVATE_SENTINEL").valuesByMode[modeIds[3]].value.r = 0.4;
  });
  fs.writeFileSync(files.snapshot, changed.inputs.snapshotBytes);
  fs.writeFileSync(files.allowlist, changed.inputs.allowlistBytes);
  const result = runSyntheticCli(root, files, changed.policy);
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "Web Dark CSS generation failed: Dark values do not match the approved candidate.");
  assert.doesNotMatch(result.stderr, /PRIVATE_SENTINEL/);
});

test("Dark CSS generation rejects changed inputs and unapproved values before output", () => {
  for (const [field, expected] of [
    ["snapshotBytes", /^Snapshot checksum mismatch\.$/],
    ["configurationBytes", /^Configuration checksum mismatch\.$/],
    ["contractBytes", /^Contract checksum mismatch\.$/],
    ["allowlistBytes", /^Allowlist checksum mismatch\.$/]
  ]) {
    const { inputs, policy } = fixture();
    inputs[field] = Buffer.concat([inputs[field], Buffer.from(" ")]);
    expectSanitized(() => generateWebDarkCssBytes(inputs, policy), expected);
  }
  const input = fixture();
  replaceSnapshot(input, (snapshot) => {
    variable(snapshot, "synthetic-base").valuesByMode[modeIds[3]].value.r = 0.4;
  });
  expectSanitized(() => generateWebDarkCssBytes(input.inputs, input.policy),
    /^Dark values do not match the approved candidate\.$/);
  const drift = fixture();
  drift.inputs.contractBytes = Buffer.from("--synthetic-alias\n--synthetic-base\n--synthetic-changed\n");
  drift.policy.contractSha256 = hash(drift.inputs.contractBytes);
  expectSanitized(() => generateWebDarkCssBytes(drift.inputs, drift.policy),
    /^Allowlist does not match the contract\.$/);
  const hidden = fixture();
  replaceSnapshot(hidden, (snapshot) => { variable(snapshot, "synthetic-base").hiddenFromPublishing = true; });
  expectSanitized(() => generateWebDarkCssBytes(hidden.inputs, hidden.policy),
    /^Publication eligibility failed: hidden or unknown publication status\.$/);
  expectSanitized(() => generateRc3WebDarkCssBytes(fixture().inputs), /^Snapshot checksum mismatch\.$/);
});

test("Dark CSS CLI rejects private paths without emitting CSS or identifiers", () => {
  const script = new URL("../src/figma/web-dark-css.mjs", import.meta.url);
  const result = spawnSync(process.execPath, [
    fileURLToPath(script),
    "PRIVATE_SENTINEL", "PRIVATE_SENTINEL", "PRIVATE_SENTINEL", "PRIVATE_SENTINEL"
  ], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr.trim(), "Web Dark CSS generation failed: Unable to read snapshot input.");
  assert.doesNotMatch(result.stderr, /PRIVATE_SENTINEL/);
  expectSanitized(() => generateRc3WebDarkCss({
    snapshotPath: "PRIVATE_SENTINEL",
    configurationPath: "PRIVATE_SENTINEL",
    contractPath: "PRIVATE_SENTINEL",
    allowlistPath: "PRIVATE_SENTINEL"
  }), /^Unable to read snapshot input\.$/);
});

test("rejects each incorrect expected digest at its intended validation stage", () => {
  for (const [field, expected] of [
    ["snapshotSha256", /^Snapshot checksum mismatch\.$/],
    ["configurationSha256", /^Configuration checksum mismatch\.$/],
    ["contractSha256", /^Contract checksum mismatch\.$/],
    ["allowlistSha256", /^Allowlist checksum mismatch\.$/],
    ["darkValuesSha256", /^Dark values do not match the approved candidate\.$/]
  ]) {
    const { inputs, policy } = fixture();
    policy[field] = "0".repeat(64);
    expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), expected);
  }
});

test("reads synthetic inputs by absolute paths and rejects missing inputs without exposing paths", (t) => {
  const { inputs, policy } = fixture();
  const { root, files } = writeSyntheticInputs(t, inputs);
  const paths = {
    snapshotPath: files.snapshot,
    configurationPath: files.configuration,
    contractPath: files.contract,
    allowlistPath: files.allowlist
  };
  assert.equal(validateWebDarkAllowlist(paths, policy).tokenCount, 3);
  assert.equal(generateWebDarkCss(paths, policy), expectedSyntheticCss);
  for (const [field, label] of [
    ["snapshotPath", "snapshot"], ["configurationPath", "configuration"],
    ["contractPath", "contract"], ["allowlistPath", "allowlist"]
  ]) {
    expectSanitized(() => validateWebDarkAllowlist({
      ...paths, [field]: path.join(root, "PRIVATE_SENTINEL")
    }, policy), new RegExp(`^Unable to read ${label} input\\.$`));
  }
});

test("rejects modified or missing checked inputs without exposing paths", () => {
  for (const [field, expected] of [
    ["snapshotBytes", /^Snapshot checksum mismatch\.$/],
    ["configurationBytes", /^Configuration checksum mismatch\.$/],
    ["contractBytes", /^Contract checksum mismatch\.$/],
    ["allowlistBytes", /^Allowlist checksum mismatch\.$/]
  ]) {
    const { inputs, policy } = fixture();
    inputs[field] = Buffer.concat([inputs[field], Buffer.from(" ")]);
    expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), expected);
  }
  expectSanitized(() => validateRc3WebDarkAllowlist({
    snapshotPath: "PRIVATE_SENTINEL",
    configurationPath: "PRIVATE_SENTINEL",
    contractPath: "PRIVATE_SENTINEL",
    allowlistPath: "PRIVATE_SENTINEL"
  }), /^Unable to read snapshot input\.$/);
});

test("CLI failures do not print supplied private paths", () => {
  const script = new URL("../src/figma/web-dark-allowlist.mjs", import.meta.url);
  const result = spawnSync(process.execPath, [
    fileURLToPath(script),
    "PRIVATE_SENTINEL", "PRIVATE_SENTINEL", "PRIVATE_SENTINEL", "PRIVATE_SENTINEL"
  ], { encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "Web Dark allowlist validation failed: Unable to read snapshot input.");
  assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL/);
});

test("rejects malformed, duplicate, unexpected and missing allowlist IDs", () => {
  for (const [change, expected] of [
    [(list) => { list.outputVariableIds[0] = "PRIVATE_SENTINEL"; }, /^Publication eligibility failed: unknown variable ID\.$/],
    [(list) => { list.outputVariableIds[0] = list.outputVariableIds[1]; }, /^Invalid snapshot-bound allowlist\.$/],
    [(list) => { list.outputVariableIds.pop(); }, /^Invalid snapshot-bound allowlist\.$/],
    [(list) => { list.dependencyVariableIds.push("PRIVATE_SENTINEL"); }, /^Invalid snapshot-bound allowlist\.$/],
    [(list) => { list.snapshotSha256 = "0".repeat(64); }, /^Invalid snapshot-bound allowlist\.$/]
  ]) {
    const { inputs, policy } = fixture();
    const allowlist = JSON.parse(inputs.allowlistBytes);
    change(allowlist);
    inputs.allowlistBytes = Buffer.from(JSON.stringify(allowlist));
    policy.allowlistSha256 = hash(inputs.allowlistBytes);
    expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), expected);
  }
  const { inputs, policy } = fixture();
  inputs.allowlistBytes = Buffer.from("{PRIVATE_SENTINEL");
  policy.allowlistSha256 = hash(inputs.allowlistBytes);
  expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), /^Invalid allowlist JSON\.$/);
});

test("rejects contract-name drift even if the contract hash is changed", () => {
  const { inputs, policy } = fixture();
  inputs.contractBytes = Buffer.from("--synthetic-alias\n--synthetic-base\n--synthetic-changed\n");
  policy.contractSha256 = hash(inputs.contractBytes);
  expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), /^Allowlist does not match the contract\.$/);
});

test("rejects an eligible source ID that is not in the name contract", () => {
  const input = fixture();
  replaceSnapshot(input, (snapshot) => {
    const extra = structuredClone(variable(snapshot, "synthetic-base"));
    extra.id = "synthetic-other";
    extra.key = "synthetic-other-key";
    extra.name = "Synthetic/Other";
    snapshot.collections.find((entry) => entry.id === PULSE_COLOR_COLLECTION_ID).variables.push(extra);
  });
  const allowlist = JSON.parse(input.inputs.allowlistBytes);
  allowlist.outputVariableIds = ["synthetic-alias", "synthetic-base", "synthetic-other"];
  input.inputs.allowlistBytes = Buffer.from(JSON.stringify(allowlist));
  input.policy.allowlistSha256 = hash(input.inputs.allowlistBytes);
  expectSanitized(() => validateWebDarkAllowlistBytes(input.inputs, input.policy), /^Allowlist does not match the contract\.$/);
});

test("rejects hidden and ambiguous source variables", () => {
  for (const [mutate, expected, cause] of [
    [(snapshot) => { variable(snapshot, "synthetic-base").hiddenFromPublishing = true; }, /^Publication eligibility failed: hidden or unknown publication status\.$/],
    [(snapshot) => { variable(snapshot, "synthetic-base").hiddenFromPublishing = null; }, /^Publication eligibility failed: hidden or unknown publication status\.$/],
    [(snapshot) => { delete variable(snapshot, "synthetic-base").hiddenFromPublishing; }, /^Snapshot validation or publication eligibility failed\.$/, "Invalid snapshot variable."],
    [(snapshot) => { snapshot.collections.find((entry) => entry.id === PULSE_COLOR_COLLECTION_ID).hiddenFromPublishing = true; }, /^Publication eligibility failed: hidden or unknown publication status\.$/],
    [(snapshot) => { variable(snapshot, "synthetic-base").name = "Synthetic/Alias"; }, /^Snapshot validation or publication eligibility failed\.$/, "Duplicate normalized CSS token names in the color collection."],
    [(snapshot) => { variable(snapshot, "synthetic-alias").valuesByMode[modeIds[0]].targetVariableId = "PRIVATE_SENTINEL"; }, /^Snapshot validation or publication eligibility failed\.$/, "Alias target is missing for variable ID synthetic-alias in mode 60796:0."]
  ]) {
    const input = fixture();
    replaceSnapshot(input, mutate);
    if (cause) expectSyntheticEligibilityCause(input, cause);
    expectSanitized(() => validateWebDarkAllowlistBytes(input.inputs, input.policy), expected);
  }
});

test("rejects alias dependencies outside the approved outputs", () => {
  const { inputs, policy } = fixture();
  inputs.contractBytes = Buffer.from("--synthetic-alias\n--synthetic-transparent\n");
  policy.contractSha256 = hash(inputs.contractBytes);
  policy.tokenCount = 2;
  const allowlist = JSON.parse(inputs.allowlistBytes);
  allowlist.outputVariableIds = ["synthetic-alias", "synthetic-transparent"];
  inputs.allowlistBytes = Buffer.from(JSON.stringify(allowlist));
  policy.allowlistSha256 = hash(inputs.allowlistBytes);
  expectSanitized(() => validateWebDarkAllowlistBytes(inputs, policy), /^Publication eligibility failed: unexpected alias dependency\.$/);
});

test("rejects invalid Dark colors and valid values differing from the candidate", () => {
  for (const [red, expected, cause] of [
    [2, /^Snapshot validation or publication eligibility failed\.$/, "Invalid COLOR channel r for alias chain synthetic-base."],
    [0.4, /^Dark values do not match the approved candidate\.$/]
  ]) {
    const input = fixture();
    replaceSnapshot(input, (snapshot) => {
      variable(snapshot, "synthetic-base").valuesByMode[modeIds[3]].value.r = red;
    });
    if (cause) expectSyntheticEligibilityCause(input, cause);
    expectSanitized(() => validateWebDarkAllowlistBytes(input.inputs, input.policy), expected);
  }
});
