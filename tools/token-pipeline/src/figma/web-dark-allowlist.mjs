import { createHash } from "node:crypto";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { toKebabCase } from "../core/token-core.mjs";
import { prepareEligibleSnapshot } from "./publication-eligibility.mjs";
import { readPrivateFile } from "./snapshot-candidates.mjs";
import { formatFigmaColor } from "./web-candidate.mjs";

export const RC3_POLICY = Object.freeze({
  snapshotSha256: "c4d6f13aa181b26fb48360050b33da9b71a61bd3365c6eabe6552a87f7530972",
  configurationSha256: "281eac3f1198dc7c885821355306eb1fb761e700f7519eece2cc2045a26813a1",
  contractSha256: "c28fc306afb3cdba182b9e3fe86721670876411001a063d700c06e273dbebd5c",
  allowlistSha256: "61ed41a41ab25c7dc9588d94f211d699313f23890ca371b4b87500d9bcde6147",
  darkValuesSha256: "869b57fbe474ca534e44e1d27343ee2a0fe33d8b5813029d752075b6130a9188",
  tokenCount: 326
});

const ELIGIBILITY_ERRORS = new Map([
  ["Publication allowlist contains an unknown variable ID.", "Publication eligibility failed: unknown variable ID."],
  ["Publication allowlist variables must be colors.", "Publication eligibility failed: variable is not a color."],
  ["Publication status must be explicitly false for allowlisted variables and their collections.",
    "Publication eligibility failed: hidden or unknown publication status."],
  ["Alias dependency is missing from the publication allowlist.",
    "Publication eligibility failed: unexpected alias dependency."],
  ["Alias dependency publication status must be explicitly false.",
    "Publication eligibility failed: hidden or unknown dependency status."]
]);

export class ValidationError extends Error {}

function fail(message) {
  throw new ValidationError(message);
}

function hash(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readInput(file, label) {
  try {
    return readPrivateFile(file);
  } catch {
    fail(`Unable to read ${label} input.`);
  }
}

function parseInput(bytes, label) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    fail(`Invalid ${label} JSON.`);
  }
}

function colorConfiguration(configuration) {
  if (!isRecord(configuration)) fail("Invalid configuration.");
  const required = ["modeMappingsByPulseMode", "requiredRoles", "roleMappings"];
  const colorFields = [...required, "validationConfiguration"];
  const includeFields = ["includeWebTypography", "includeWebShape", "includeIosShape", "includeIosXcassets"];
  if (
    required.some((field) => !Object.hasOwn(configuration, field)) ||
    Object.keys(configuration).some((field) => !colorFields.includes(field) && !includeFields.includes(field)) ||
    includeFields.some((field) => Object.hasOwn(configuration, field) && typeof configuration[field] !== "boolean")
  ) {
    fail("Invalid configuration.");
  }
  return Object.fromEntries(colorFields.filter((field) => Object.hasOwn(configuration, field))
    .map((field) => [field, configuration[field]]));
}

function validate(inputs, policy) {
  if (
    !isRecord(policy) || !Number.isSafeInteger(policy.tokenCount) || policy.tokenCount < 1 ||
    ["snapshotSha256", "configurationSha256", "contractSha256", "allowlistSha256", "darkValuesSha256"]
      .some((field) => typeof policy[field] !== "string" || !/^[a-f0-9]{64}$/.test(policy[field]))
  ) {
    fail("Invalid validation policy.");
  }
  for (const [field, expected, label] of [
    ["snapshotBytes", policy.snapshotSha256, "Snapshot"],
    ["configurationBytes", policy.configurationSha256, "Configuration"],
    ["contractBytes", policy.contractSha256, "Contract"],
    ["allowlistBytes", policy.allowlistSha256, "Allowlist"]
  ]) {
    if (!Buffer.isBuffer(inputs[field]) || hash(inputs[field]) !== expected) {
      fail(`${label} checksum mismatch.`);
    }
  }
  const text = inputs.contractBytes.toString("utf8");
  if (!/^(?:--[a-z0-9]+(?:-[a-z0-9]+)*\n)+$/.test(text)) fail("Invalid contract formatting.");
  const names = text.slice(0, -1).split("\n");
  if (
    names.length !== policy.tokenCount || new Set(names).size !== names.length ||
    names.some((name, index) => index > 0 && names[index - 1] >= name)
  ) {
    fail("Invalid contract selection.");
  }

  const configuration = colorConfiguration(parseInput(inputs.configurationBytes, "configuration"));
  const allowlist = parseInput(inputs.allowlistBytes, "allowlist");
  const fields = ["schemaVersion", "snapshotSha256", "outputVariableIds", "dependencyVariableIds"];
  if (
    !isRecord(allowlist) || Object.keys(allowlist).length !== fields.length ||
    fields.some((field) => !Object.hasOwn(allowlist, field)) ||
    allowlist.schemaVersion !== 1 || allowlist.snapshotSha256 !== policy.snapshotSha256 ||
    !Array.isArray(allowlist.outputVariableIds) || allowlist.outputVariableIds.length !== policy.tokenCount ||
    allowlist.outputVariableIds.some((id) => typeof id !== "string" || !id) ||
    new Set(allowlist.outputVariableIds).size !== policy.tokenCount ||
    !Array.isArray(allowlist.dependencyVariableIds) || allowlist.dependencyVariableIds.length !== 0
  ) {
    fail("Invalid snapshot-bound allowlist.");
  }

  let prepared;
  try {
    prepared = prepareEligibleSnapshot(inputs.snapshotBytes, policy.snapshotSha256, configuration, allowlist);
  } catch (error) {
    fail(ELIGIBILITY_ERRORS.get(error?.message) ?? "Snapshot validation or publication eligibility failed.");
  }
  const dark = prepared.model.themes.find((theme) => theme.mode === "dark" && theme.contrast === "default");
  if (!dark) fail("Dark theme is missing.");
  const colors = new Map();
  for (const color of dark.colors) {
    const name = `--${toKebabCase(color.name)}`;
    if (colors.has(name)) fail("Source variable names are ambiguous.");
    colors.set(name, color);
  }
  const selectedIds = new Set(allowlist.outputVariableIds);
  const declarations = [];
  for (const name of names) {
    const color = colors.get(name);
    if (!color || !selectedIds.delete(color.variableId)) fail("Allowlist does not match the contract.");
    declarations.push({ name, value: formatFigmaColor(color.color) });
  }
  if (selectedIds.size !== 0) fail("Allowlist does not match the contract.");
  const values = declarations.map(({ name, value }) => `${name}\t${value}\n`).join("");
  if (hash(Buffer.from(values, "utf8")) !== policy.darkValuesSha256) {
    fail("Dark values do not match the approved candidate.");
  }
  return {
    assessment: { assessment: "eligibility-only", tokenCount: names.length, themeCount: prepared.eligibility.themeIds.length },
    declarations
  };
}

export function prepareWebDarkAllowlistBytes(inputs, policy) {
  try {
    return validate(inputs, policy);
  } catch (error) {
    if (error instanceof ValidationError) throw error;
    fail("Unexpected validation failure.");
  }
}

export function validateWebDarkAllowlistBytes(inputs, policy) {
  return prepareWebDarkAllowlistBytes(inputs, policy).assessment;
}

export function validateRc3WebDarkAllowlistBytes(inputs) {
  return validateWebDarkAllowlistBytes(inputs, RC3_POLICY);
}

function readInputs({ snapshotPath, configurationPath, contractPath, allowlistPath }) {
  return {
    snapshotBytes: readInput(snapshotPath, "snapshot"),
    configurationBytes: readInput(configurationPath, "configuration"),
    contractBytes: readInput(contractPath, "contract"),
    allowlistBytes: readInput(allowlistPath, "allowlist")
  };
}

export function prepareWebDarkAllowlist(paths, policy) {
  return prepareWebDarkAllowlistBytes(readInputs(paths), policy);
}

export function validateWebDarkAllowlist(paths, policy) {
  return prepareWebDarkAllowlist(paths, policy).assessment;
}

export function validateRc3WebDarkAllowlist(paths) {
  return validateWebDarkAllowlist(paths, RC3_POLICY);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4) fail("Expected snapshot, configuration, contract and allowlist paths.");
    const result = validateRc3WebDarkAllowlist({
      snapshotPath: args[0], configurationPath: args[1], contractPath: args[2], allowlistPath: args[3]
    });
    console.log(`Eligibility only: ${result.tokenCount} tokens across ${result.themeCount} themes.`);
  } catch (error) {
    const message = error instanceof ValidationError ? error.message : "Unexpected validation failure.";
    console.error(`Web Dark allowlist validation failed: ${message}`);
    process.exitCode = 1;
  }
}
