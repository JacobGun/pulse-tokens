import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { CURRENT_CSS } from "../config.mjs";
import { validateSnapshot } from "./snapshot-validator.mjs";
import { assertNoLinks, repositoryPaths, validateSnapshotOutputPath } from "./snapshot-cli.mjs";
import { buildPulseColorModel } from "./color-model.mjs";
import { PULSE_COLOR_MODES, renderFigmaWebCandidates } from "./web-candidate.mjs";
import { ANDROID_VIEW_FILES, renderAndroidViewsCandidates } from "./android-views-candidate.mjs";
import { renderIosCandidates } from "./ios-candidate.mjs";

export function readPrivateFile(file) {
  if (typeof file !== "string" || !path.isAbsolute(file)) {
    throw new Error("An absolute input file path is required.");
  }
  assertNoLinks(file);
  if (!fs.statSync(file).isFile()) throw new Error("Input must be a regular file.");
  return fs.readFileSync(file);
}

export function parseJson(bytes, label) {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error(`${label} is not valid JSON.`, { cause: error });
    throw error;
  }
}

function checkConfiguration(configuration) {
  const required = ["modeMappingsByPulseMode", "requiredRoles", "roleMappings"];
  const allowed = [...required, "validationConfiguration"];
  if (
    !configuration || typeof configuration !== "object" || Array.isArray(configuration) ||
    required.some((key) => !Object.hasOwn(configuration, key)) ||
    Object.keys(configuration).some((key) => !allowed.includes(key))
  ) {
    throw new Error("Configuration must explicitly supply mode mappings, required roles, and role mappings.");
  }
}

export function prepareSnapshot(bytes, expectedSha256, configuration) {
  if (!Buffer.isBuffer(bytes)) throw new Error("Snapshot bytes are required.");
  if (typeof expectedSha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(expectedSha256)) {
    throw new Error("An independently supplied SHA-256 checksum is required.");
  }
  const checksum = createHash("sha256").update(bytes).digest("hex");
  if (checksum !== expectedSha256.toLowerCase()) throw new Error("Snapshot SHA-256 checksum mismatch.");
  const normalized = parseJson(bytes, "Snapshot");
  checkConfiguration(configuration);
  let validation;
  try {
    validation = validateSnapshot(normalized, configuration.validationConfiguration);
  } catch (error) {
    throw new Error("Snapshot validation failed; check schema, configured modes, values, and aliases.", { cause: error });
  }
  try {
    const model = buildPulseColorModel(normalized, configuration);
    return { sha256: checksum, normalized, validation, model };
  } catch (error) {
    throw new Error("Candidate generation failed; check explicit mode and role mappings, colors, and platform names.", { cause: error });
  }
}

export function buildSnapshotCandidates(bytes, expectedSha256, configuration, currentCss) {
  const { sha256, validation, model } = prepareSnapshot(bytes, expectedSha256, configuration);
  try {
    const web = renderFigmaWebCandidates(model, currentCss, validation);
    const android = renderAndroidViewsCandidates(model, validation);
    const ios = renderIosCandidates(model, validation);
    if (
      web.files.length !== PULSE_COLOR_MODES.length ||
      web.files.some((entry, index) => entry.file !== PULSE_COLOR_MODES[index].file || typeof entry.css !== "string") ||
      android.files.length !== ANDROID_VIEW_FILES.length ||
      android.files.some((entry, index) => entry.directory !== ANDROID_VIEW_FILES[index].directory ||
        entry.file !== ANDROID_VIEW_FILES[index].file || typeof entry.xml !== "string") ||
      ios.files.length !== 1 || ios.files[0].file !== "PulseColors.generated.swift" ||
      typeof ios.files[0].swift !== "string"
    ) {
      throw new Error("Incomplete platform candidate output.");
    }
    const files = [
      ...web.files.map(({ file, css }) => [["web", file], css]),
      [["web", "report.json"], `${JSON.stringify(web.report, null, 2)}\n`],
      ...android.files.map(({ directory, file, xml }) => [["android", directory, file], xml]),
      [["android", "report.json"], `${JSON.stringify(android.report, null, 2)}\n`],
      [["ios", ios.files[0].file], ios.files[0].swift],
      [["ios", "report.json"], `${JSON.stringify(ios.report, null, 2)}\n`]
    ];
    return { sha256, files };
  } catch (error) {
    throw new Error("Candidate generation failed; check explicit mode and role mappings, colors, and platform names.", { cause: error });
  }
}

export function generateSnapshotCandidates(snapshotPath, expectedSha256, outputPath, configurationPath) {
  const bytes = readPrivateFile(snapshotPath);
  const configuration = parseJson(readPrivateFile(configurationPath), "Configuration");
  const bundle = buildSnapshotCandidates(bytes, expectedSha256, configuration, fs.readFileSync(CURRENT_CSS, "utf8"));
  const destination = validateSnapshotOutputPath(outputPath, repositoryPaths());
  const rechecked = validateSnapshotOutputPath(destination.output, repositoryPaths());
  if (destination.canonicalParent !== rechecked.canonicalParent) {
    throw new Error("Candidate output parent changed during validation.");
  }
  fs.mkdirSync(destination.output, { mode: 0o700 });
  for (const parts of [["web"], ["android"], ["android", "values"], ["android", "values-night"], ["ios"]]) {
    fs.mkdirSync(path.join(destination.output, ...parts), { mode: 0o700 });
  }
  for (const [parts, content] of bundle.files) {
    fs.writeFileSync(path.join(destination.output, ...parts), content, { encoding: "utf8", flag: "wx", mode: 0o600 });
  }
  return { outputPath: destination.output, sha256: bundle.sha256 };
}

function main(args) {
  if (args.length !== 4) {
    throw new Error("Usage: snapshot-candidates <snapshot.json> <sha256> <new-absolute-output-directory> <configuration.json>");
  }
  const result = generateSnapshotCandidates(...args);
  console.log("Private candidates only; not approved for release.");
  console.log(`Output: ${result.outputPath}`);
  console.log(`Snapshot SHA-256: ${result.sha256}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(`Snapshot candidate generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
