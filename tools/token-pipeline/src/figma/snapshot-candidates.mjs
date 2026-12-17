import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { CURRENT_CSS, CURRENT_SHAPE_CSS, CURRENT_TYPOGRAPHY_CSS } from "../config.mjs";
import { validateSnapshot } from "./snapshot-validator.mjs";
import { assertNoLinks, repositoryPaths, validateSnapshotOutputPath } from "./snapshot-cli.mjs";
import { buildPulseColorModel } from "./color-model.mjs";
import { PULSE_COLOR_MODES, renderFigmaWebCandidates } from "./web-candidate.mjs";
import { ANDROID_VIEW_FILES, renderAndroidViewsCandidates } from "./android-views-candidate.mjs";
import { renderIosCandidates } from "./ios-candidate.mjs";
import { buildPulseTypographyModel } from "./typography-model.mjs";
import { renderTypographyWebCandidate } from "./typography-web-candidate.mjs";
import { buildPulseShapeModel } from "./shape-model.mjs";
import { renderShapeWebCandidate } from "./shape-web-candidate.mjs";
import { renderShapeIosCandidate } from "./shape-ios-candidate.mjs";
import { renderIosXcassetsCandidate } from "./ios-xcassets-candidate.mjs";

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

export function validateCandidatePaths(files) {
  if (!Array.isArray(files)) throw new Error("Invalid candidate file list.");
  const paths = new Map();
  const directories = new Map();
  for (const entry of files) {
    if (
      !Array.isArray(entry) || entry.length !== 2 ||
      !Array.isArray(entry[0]) || entry[0].length < 2 ||
      typeof entry[1] !== "string" ||
      !["web", "android", "ios"].includes(entry[0][0])
    ) {
      throw new Error("Invalid candidate file path.");
    }
    const parts = entry[0];
    for (const part of parts) {
      if (
        typeof part !== "string" || part.length > 255 ||
        !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(part) || part.endsWith(".") ||
        /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
      ) {
        throw new Error("Invalid candidate file path.");
      }
    }
    for (let index = 1; index <= parts.length; index += 1) {
      const current = parts.slice(0, index);
      const name = current.join("/");
      const key = name.toLowerCase();
      const kind = index === parts.length ? "file" : "directory";
      const previous = paths.get(key);
      if (previous && (previous.name !== name || previous.kind !== kind || kind === "file")) {
        throw new Error("Duplicate or conflicting candidate file path.");
      }
      paths.set(key, { name, kind });
      if (kind === "directory") directories.set(key, current);
    }
  }
  return [...directories.values()].sort((left, right) =>
    left.length - right.length || (left.join("/") < right.join("/") ? -1 : left.join("/") > right.join("/") ? 1 : 0)
  );
}

export function buildSnapshotCandidates(bytes, expectedSha256, configuration, currentCss, currentTypographyCss, currentShapeCss) {
  let baseConfiguration = configuration;
  let includeWebTypography;
  let includeWebShape;
  let includeIosShape;
  let includeIosXcassets;
  if (configuration && typeof configuration === "object" && !Array.isArray(configuration)) {
    ({ includeWebTypography, includeWebShape, includeIosShape, includeIosXcassets, ...baseConfiguration } = configuration);
  }
  const { sha256, normalized, validation, model } = prepareSnapshot(bytes, expectedSha256, baseConfiguration);
  if (includeWebTypography !== undefined && typeof includeWebTypography !== "boolean") {
    throw new Error("The includeWebTypography option must be a boolean.");
  }
  if (includeWebShape !== undefined && typeof includeWebShape !== "boolean") {
    throw new Error("The includeWebShape option must be a boolean.");
  }
  if (includeIosShape !== undefined && typeof includeIosShape !== "boolean") {
    throw new Error("The includeIosShape option must be a boolean.");
  }
  if (includeIosXcassets !== undefined && typeof includeIosXcassets !== "boolean") {
    throw new Error("The includeIosXcassets option must be a boolean.");
  }
  let files;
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
    files = [
      ...web.files.map(({ file, css }) => [["web", file], css]),
      [["web", "report.json"], `${JSON.stringify(web.report, null, 2)}\n`],
      ...android.files.map(({ directory, file, xml }) => [["android", directory, file], xml]),
      [["android", "report.json"], `${JSON.stringify(android.report, null, 2)}\n`],
      [["ios", ios.files[0].file], ios.files[0].swift],
      [["ios", "report.json"], `${JSON.stringify(ios.report, null, 2)}\n`]
    ];
  } catch (error) {
    throw new Error("Candidate generation failed; check explicit mode and role mappings, colors, and platform names.", { cause: error });
  }
  if (includeWebTypography === true) {
    try {
      const typographyModel = buildPulseTypographyModel(normalized);
      for (const [collectionId, modeId] of Object.entries(typographyModel.collectionModeSelections)) {
        const collection = normalized.collections.find(({ id }) => id === collectionId);
        if (!collection || !collection.modes.some(({ id }) => id === modeId)) {
          throw new Error("A configured typography collection or mode is missing.");
        }
      }
      const typography = renderTypographyWebCandidate(typographyModel, currentTypographyCss);
      if (typography.file !== "pulse-typography-candidate.css" || typeof typography.css !== "string") {
        throw new Error("Incomplete Web typography candidate output.");
      }
      const properties = typographyModel.roles.flatMap(({ properties: roleProperties }) => Object.values(roleProperties));
      const typographyReport = {
        validation: {
          status: "passed",
          roleCount: typographyModel.roles.length,
          propertyCount: properties.length,
          aliasCount: properties.filter(({ aliasChain }) => aliasChain.length > 1).length,
          emphasizedRoleCount: typographyModel.roles.filter(({ properties: roleProperties }) =>
            Object.hasOwn(roleProperties, "weightEmphasized")
          ).length,
          collectionModeSelections: typographyModel.collectionModeSelections
        },
        comparison: typography.report.comparison
      };
      files.push(
        [["web", "pulse-typography-candidate.css"], typography.css],
        [["web", "typography-report.json"], `${JSON.stringify(typographyReport, null, 2)}\n`]
      );
    } catch (error) {
      throw new Error("Typography candidate generation failed; check typography modes, values, and Web formatting.", { cause: error });
    }
  }
  let shapeModel;
  if (includeWebShape === true) {
    try {
      shapeModel = buildPulseShapeModel(normalized);
      const shape = renderShapeWebCandidate(shapeModel, currentShapeCss);
      if (shape.file !== "pulse-shape-candidate.css" || typeof shape.css !== "string") {
        throw new Error("Incomplete Web shape candidate output.");
      }
      const shapeReport = {
        validation: {
          status: "passed",
          cornerCount: shapeModel.corners.length,
          aliasCount: shapeModel.corners.filter(({ aliasChain }) => aliasChain.length > 1).length,
          collectionModeSelections: shapeModel.collectionModeSelections
        },
        comparison: shape.report.comparison
      };
      files.push(
        [["web", "pulse-shape-candidate.css"], shape.css],
        [["web", "shape-report.json"], `${JSON.stringify(shapeReport, null, 2)}\n`]
      );
    } catch (error) {
      throw new Error("Shape candidate generation failed; check shape modes, values, and Web formatting.", { cause: error });
    }
  }
  if (includeIosShape === true) {
    try {
      if (!shapeModel) shapeModel = buildPulseShapeModel(normalized);
      const shape = renderShapeIosCandidate(shapeModel);
      if (shape.file !== "PulseCornerRadius.generated.swift" || typeof shape.swift !== "string" || !shape.report) {
        throw new Error("Incomplete iOS shape candidate output.");
      }
      files.push(
        [["ios", shape.file], shape.swift],
        [["ios", "shape-report.json"], `${JSON.stringify({ validation, ...shape.report }, null, 2)}\n`]
      );
    } catch (error) {
      throw new Error("iOS shape candidate generation failed; check shape modes, values, and Swift identifiers.", { cause: error });
    }
  }
  if (includeIosXcassets === true) {
    try {
      const xcassets = renderIosXcassetsCandidate(model);
      if (
        !Array.isArray(xcassets.files) ||
        !Array.isArray(xcassets.report?.assets) ||
        xcassets.files.length !== xcassets.report.assets.length + 1 ||
        xcassets.files[0]?.path !== "PulseColors.xcassets/Contents.json" ||
        xcassets.files.slice(1).some(({ path: file }, index) =>
          typeof file !== "string" ||
          !/^PulseColors\.xcassets\/[a-zA-Z][a-zA-Z0-9]*\.colorset\/Contents\.json$/.test(file) ||
          file !== `PulseColors.xcassets/${xcassets.report.assets[index].assetName}.colorset/Contents.json`
        )
      ) {
        throw new Error("Incomplete XCAssets candidate output.");
      }
      files.push(
        ...xcassets.files.map(({ path: file, content }) => [["ios", ...file.split("/")], content]),
        [["ios", "xcassets-report.json"], `${JSON.stringify({ validation, ...xcassets.report }, null, 2)}\n`]
      );
    } catch (error) {
      throw new Error("XCAssets candidate generation failed; check asset names, roles, and colors.", { cause: error });
    }
  }
  validateCandidatePaths(files);
  return { sha256, files };
}

export function generateSnapshotCandidates(snapshotPath, expectedSha256, outputPath, configurationPath) {
  const bytes = readPrivateFile(snapshotPath);
  const configuration = parseJson(readPrivateFile(configurationPath), "Configuration");
  const bundle = buildSnapshotCandidates(
    bytes,
    expectedSha256,
    configuration,
    fs.readFileSync(CURRENT_CSS, "utf8"),
    configuration?.includeWebTypography === true ? fs.readFileSync(CURRENT_TYPOGRAPHY_CSS, "utf8") : undefined,
    configuration?.includeWebShape === true ? fs.readFileSync(CURRENT_SHAPE_CSS, "utf8") : undefined
  );
  const destination = validateSnapshotOutputPath(outputPath, repositoryPaths());
  const rechecked = validateSnapshotOutputPath(destination.output, repositoryPaths());
  if (destination.canonicalParent !== rechecked.canonicalParent) {
    throw new Error("Candidate output parent changed during validation.");
  }
  const directories = validateCandidatePaths(bundle.files);
  fs.mkdirSync(destination.output, { mode: 0o700 });
  for (const parts of directories) {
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
