import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";
import { toAndroidName, toCamelCase, toKebabCase } from "../core/token-core.mjs";
import { normalizeLocalVariablesResponse } from "./normalizer.mjs";
import { buildPulseColorModel, PULSE_COLOR_COLLECTION_ID } from "./color-model.mjs";
import { buildFigmaWebCandidates, PULSE_COLOR_MODES } from "./web-candidate.mjs";
import { ANDROID_VIEW_FILES, buildAndroidViewsCandidates } from "./android-views-candidate.mjs";
import { buildIosCandidates } from "./ios-candidate.mjs";

const modeIds = ["60796:0", "60796:1", "60796:2", "60796:3", "60796:4", "60796:5"];
const swiftThemes = ["light", "lightMediumContrast", "lightHighContrast", "dark", "darkMediumContrast", "darkHighContrast"];
const swiftModeIds = [modeIds[0], modeIds[2], modeIds[1], modeIds[3], modeIds[5], modeIds[4]];
const validationConfiguration = {
  collections: [{ id: PULSE_COLOR_COLLECTION_ID, modeIds }],
  theme: { collectionId: PULSE_COLOR_COLLECTION_ID, lightModeId: modeIds[0], darkModeId: modeIds[3] }
};

export function syntheticFixture() {
  const collection = {
    id: PULSE_COLOR_COLLECTION_ID,
    key: "synthetic-collection-key",
    name: "Synthetic color fixture",
    defaultModeId: modeIds[0],
    modes: modeIds.map((modeId, index) => ({ modeId, name: `Synthetic mode ${index}` }))
  };
  const variable = (id, name, valuesByMode) => ({
    id, key: `${id}-key`, name, variableCollectionId: collection.id, resolvedType: "COLOR", valuesByMode
  });
  const base = variable("synthetic-base", "Synthetic/Base", Object.fromEntries(modeIds.map((id, index) =>
    [id, { r: index / 10, g: 0.12345678901234568, b: 1, a: 0.07999999821186066 }]
  )));
  const alias = variable("synthetic-alias", "Synthetic/Alias", Object.fromEntries(modeIds.map((id) =>
    [id, { type: "VARIABLE_ALIAS", id: base.id }]
  )));
  const transparent = variable("synthetic-transparent", "Synthetic/Transparent", Object.fromEntries(modeIds.map((id) =>
    [id, { r: 1, g: 0, b: 0, a: 0 }]
  )));
  return {
    status: 200,
    error: false,
    meta: {
      variableCollections: { [collection.id]: collection },
      variables: { [base.id]: base, [alias.id]: alias, [transparent.id]: transparent }
    }
  };
}

const expectedPaths = [
  "web/pulse-light-candidate.css",
  "web/pulse-light-high-contrast-candidate.css",
  "web/pulse-light-medium-contrast-candidate.css",
  "web/pulse-dark-candidate.css",
  "web/pulse-dark-high-contrast-candidate.css",
  "web/pulse-dark-medium-contrast-candidate.css",
  "android/values/colors.generated.xml",
  "android/values/colors.mc.generated.xml",
  "android/values/colors.hc.generated.xml",
  "android/values-night/colors.generated.xml",
  "android/values-night/colors.mc.generated.xml",
  "android/values-night/colors.hc.generated.xml",
  "ios/PulseColors.generated.swift"
];

function requireCondition(condition, message) {
  if (!condition) throw new Error(message);
}

function byte(value) {
  return Math.round(value * 255);
}

function cssValue({ r, g, b, a }) {
  const rgb = [r, g, b].map(byte);
  return a === 1
    ? `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`
    : `rgba(${rgb.join(", ")}, ${a})`;
}

function androidValue({ r, g, b, a }) {
  return `#${[a, r, g, b].map((value) => byte(value).toString(16).padStart(2, "0").toUpperCase()).join("")}`;
}

function swiftValue({ r, g, b, a }) {
  return `PulseRGBA(red: ${JSON.stringify(r)}, green: ${JSON.stringify(g)}, blue: ${JSON.stringify(b)}, alpha: ${JSON.stringify(a)})`;
}

function sorted(lines) {
  return lines.sort((left, right) => left < right ? -1 : left > right ? 1 : 0);
}

export function verifySyntheticBundle(bundle) {
  const { model, files } = bundle;
  requireCondition(model?.themes?.length === 6 && files instanceof Map, "Invalid synthetic candidate bundle.");
  requireCondition(PULSE_COLOR_MODES.length === 6 && ANDROID_VIEW_FILES.length === 6, "Unexpected candidate mode count.");
  requireCondition(files.size === expectedPaths.length && expectedPaths.every((name) =>
    files.has(name) && typeof files.get(name) === "string"), "Incomplete synthetic candidate output.");
  const themes = new Map(model.themes.map((theme) => [theme.modeId, theme]));
  requireCondition(themes.size === 6 && modeIds.every((id) => themes.has(id)), "Missing synthetic themes.");
  for (const theme of themes.values()) {
    requireCondition(theme.colors.length === 3, "Unexpected synthetic color count.");
  }
  for (const { id, slug, file } of PULSE_COLOR_MODES) {
    const declarations = sorted(themes.get(id).colors.map(({ name, color }) =>
      `  --${toKebabCase(name)}: ${cssValue(color)};`
    ));
    const expected = `[data-pulse-figma-mode="${slug}"] {\n${declarations.join("\n")}\n}\n`;
    requireCondition(files.get(`web/${file}`) === expected, `Invalid Web candidate ${file}.`);
  }
  for (const { mode, contrast, directory, file, prefix } of ANDROID_VIEW_FILES) {
    const theme = model.themes.find((item) => item.mode === mode && item.contrast === contrast);
    requireCondition(Boolean(theme), `Missing Android theme ${mode}/${contrast}.`);
    const declarations = sorted(theme.colors.map(({ name, color }) =>
      `  <color name="${prefix}${toAndroidName(name)}">${androidValue(color)}</color>`
    ));
    const expected = `<?xml version="1.0" encoding="UTF-8"?>\n<resources>\n${declarations.join("\n")}\n</resources>\n`;
    requireCondition(files.get(`android/${directory}/${file}`) === expected, `Invalid Android candidate ${directory}/${file}.`);
  }
  const swift = files.get("ios/PulseColors.generated.swift");
  const enumBody = swift.match(/public enum PulseColorTheme: CaseIterable \{\n([\s\S]*?)\n\}/);
  requireCondition(Boolean(enumBody), "Missing Swift themes.");
  requireCondition(enumBody[1] === swiftThemes.map((name) => `  case ${name}`).join("\n"), "Invalid Swift themes.");
  const tokenBody = swift.match(/public enum PulseColorToken: CaseIterable \{\n([\s\S]*?)\n\}/);
  const colors = themes.get(swiftModeIds[0]).colors;
  const identifiers = sorted(colors.map(({ name }) => toCamelCase(name)));
  requireCondition(Boolean(tokenBody) && tokenBody[1] === identifiers.map((name) => `  case ${name}`).join("\n"), "Invalid Swift token identifiers.");
  const switches = [...swift.matchAll(/^    case \.(\w+):\n      switch theme \{\n((?:[^\n]*\n){6})      \}/gm)];
  requireCondition(switches.length === identifiers.length && switches.every(([ , name ], index) =>
    name === identifiers[index]), "Incomplete Swift token lookup.");
  for (const [, identifier, body] of switches) {
    const expected = swiftModeIds.map((modeId, index) => {
      const color = themes.get(modeId).colors.find(({ name }) => toCamelCase(name) === identifier);
      requireCondition(Boolean(color), `Missing Swift color ${identifier}.`);
      return `      case .${swiftThemes[index]}: return ${swiftValue(color.color)}\n`;
    }).join("");
    requireCondition(body === expected, `Invalid Swift color ${identifier}.`);
  }
  requireCondition(!/\bdefault\s*:|fatalError/.test(swift), "Swift candidate contains a fallback.");
}

export function buildSyntheticBundle(response = syntheticFixture()) {
  validateExport(response, validationConfiguration);
  const normalized = normalizeLocalVariablesResponse(response);
  const model = buildPulseColorModel(normalized, { requiredRoles: [], roleMappings: {} });
  const options = { validationConfiguration };
  const web = buildFigmaWebCandidates(response, ":root {}\n", options);
  const android = buildAndroidViewsCandidates(response, options);
  const ios = buildIosCandidates(response, options);
  const entries = [
    ...web.files.map(({ file, css }) => [`web/${file}`, css]),
    ...android.files.map(({ directory, file, xml }) => [`android/${directory}/${file}`, xml]),
    ...ios.files.map(({ file, swift }) => [`ios/${file}`, swift])
  ];
  const files = new Map(entries);
  requireCondition(files.size === entries.length, "Duplicate synthetic candidate output.");
  const bundle = { model, files };
  verifySyntheticBundle(bundle);
  return bundle;
}

export function writeSyntheticBundle(bundle, runnerTemp) {
  verifySyntheticBundle(bundle);
  requireCondition(typeof runnerTemp === "string" && path.isAbsolute(runnerTemp), "An absolute runner temporary directory is required.");
  const stats = fs.lstatSync(runnerTemp);
  requireCondition(stats.isDirectory() && !stats.isSymbolicLink(), "Runner temporary directory must be a real directory.");
  const output = path.join(runnerTemp, "pulse-synthetic-candidates");
  fs.mkdirSync(output);
  for (const directory of ["web", "android", "ios"]) fs.mkdirSync(path.join(output, directory));
  for (const directory of ["values", "values-night"]) fs.mkdirSync(path.join(output, "android", directory));
  const manifest = {
    schemaVersion: 1,
    source: "synthetic-test-data",
    candidateOnly: true,
    themes: swiftThemes,
    colorsPerTheme: 3,
    files: [...bundle.files].map(([name, content]) => ({
      path: name,
      sha256: createHash("sha256").update(content, "utf8").digest("hex")
    }))
  };
  const outputs = [...bundle.files, ["manifest.json", `${JSON.stringify(manifest, null, 2)}\n`]];
  for (const [name, content] of outputs) {
    const file = path.join(output, ...name.split("/"));
    fs.writeFileSync(file, content, { encoding: "utf8", flag: "wx" });
    requireCondition(fs.readFileSync(file, "utf8") === content, `Unable to verify written candidate ${name}.`);
  }
  return output;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    requireCondition(process.argv.length === 2, "Synthetic artifact generation does not accept arguments.");
    const output = writeSyntheticBundle(buildSyntheticBundle(), process.env.RUNNER_TEMP);
    console.log(`Synthetic candidates verified and staged at ${output}.`);
  } catch (error) {
    console.error(`Synthetic artifact generation failed: ${error.message}`);
    process.exitCode = 1;
  }
}
