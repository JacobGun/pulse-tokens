import { toKebabCase } from "../core/token-core.mjs";
import { analyzeVariableNames, normalizeLocalVariablesResponse } from "./normalizer.mjs";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";

export const PULSE_COLOR_COLLECTION_ID = "VariableCollectionId:60796:13918";
export const PULSE_COLOR_MODES = Object.freeze([
  { id: "60796:0", slug: "light", file: "pulse-light-candidate.css" },
  { id: "60796:1", slug: "light-high-contrast", file: "pulse-light-high-contrast-candidate.css" },
  { id: "60796:2", slug: "light-medium-contrast", file: "pulse-light-medium-contrast-candidate.css" },
  { id: "60796:3", slug: "dark", file: "pulse-dark-candidate.css" },
  { id: "60796:4", slug: "dark-high-contrast", file: "pulse-dark-high-contrast-candidate.css" },
  { id: "60796:5", slug: "dark-medium-contrast", file: "pulse-dark-medium-contrast-candidate.css" }
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function checkedColor(value, chain) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`Invalid COLOR value for alias chain ${chain.join(" -> ")}.`);
  }
  const alpha = Object.hasOwn(value, "a") ? value.a : 1;
  for (const [channel, number] of Object.entries({ r: value.r, g: value.g, b: value.b, a: alpha })) {
    if (typeof number !== "number" || !Number.isFinite(number) || number < 0 || number > 1) {
      throw new Error(`Invalid COLOR channel ${channel} for alias chain ${chain.join(" -> ")}.`);
    }
  }
  return { r: value.r, g: value.g, b: value.b, a: alpha };
}

export function formatFigmaColor(value) {
  const color = checkedColor(value, ["literal"]);
  const channels = [color.r, color.g, color.b].map((channel) => Math.round(channel * 255));
  if (color.a === 1) {
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }
  return `rgba(${channels.join(", ")}, ${color.a})`;
}

export function createColorResolver(normalized) {
  const records = new Map(
    normalized.collections.flatMap((collection) =>
      collection.variables.map((variable) => [variable.id, { collection, variable }])
    )
  );
  return function resolveColor(sourceId, sourceModeId, collectionModeIds = new Map()) {
    const chain = [];
    const visited = new Set();
    const source = records.get(sourceId);
    if (!source) throw new Error(`Missing source variable ${sourceId}; alias chain: ${sourceId}.`);
    const selections = new Map(collectionModeIds);
    if (selections.has(source.collection.id) && selections.get(source.collection.id) !== sourceModeId) {
      throw new Error(`Conflicting mode mapping for source collection ${source.collection.id}.`);
    }
    selections.set(source.collection.id, sourceModeId);
    let id = sourceId;
    while (true) {
      chain.push(id);
      if (visited.has(id)) {
        throw new Error(`Circular color alias; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      visited.add(id);
      const record = records.get(id);
      if (!record) {
        throw new Error(`Missing color alias target ${id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (record.variable.resolvedType !== "COLOR") {
        throw new Error(`Incompatible variable type ${record.variable.resolvedType}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      const modeId = selections.get(record.collection.id);
      if (typeof modeId !== "string" || !modeId) {
        throw new Error(`Explicit mode mapping required for collection ${record.collection.id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (!record.collection.modes.some((mode) => mode.id === modeId)) {
        throw new Error(`Mode ${modeId} is absent from collection ${record.collection.id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      const modeValue = record.variable.valuesByMode[modeId];
      if (!modeValue) {
        throw new Error(`Missing mode value ${modeId} for variable ${id}; source ${sourceId}; alias chain: ${chain.join(" -> ")}.`);
      }
      if (modeValue.kind === "alias") {
        id = modeValue.targetVariableId;
      } else if (modeValue.kind === "literal") {
        return { color: checkedColor(modeValue.value, chain), chain };
      } else {
        throw new Error(`Invalid mode value for variable ${id}; alias chain: ${chain.join(" -> ")}.`);
      }
    }
  };
}

function parseDeclarations(css) {
  const result = new Map();
  for (const match of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    if (result.has(match[1])) throw new Error(`Duplicate CSS declaration: ${match[1]}.`);
    result.set(match[1], match[2].trim());
  }
  return result;
}

function parseCssColor(value) {
  const input = value.trim();
  const hex = input.match(/^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i);
  if (hex) {
    let digits = hex[1];
    if (digits.length <= 4) digits = [...digits].map((digit) => digit + digit).join("");
    const components = [0, 2, 4].map((index) => parseInt(digits.slice(index, index + 2), 16));
    components.push(digits.length === 8 ? parseInt(digits.slice(6, 8), 16) / 255 : 1);
    return components;
  }
  const rgb = input.match(/^(rgb|rgba)\((.*)\)$/i);
  if (!rgb) throw new Error(`Unsupported CSS color for comparison: ${value}.`);
  const parts = rgb[2].split(",").map((part) => part.trim());
  const expected = rgb[1].toLowerCase() === "rgba" ? 4 : 3;
  if (parts.length !== expected) throw new Error(`Invalid CSS color for comparison: ${value}.`);
  const components = parts.map((part, index) => {
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?%?$/i.test(part)) {
      throw new Error(`Invalid CSS color for comparison: ${value}.`);
    }
    const percentage = part.endsWith("%");
    const number = Number(percentage ? part.slice(0, -1) : part);
    const scaled = percentage ? number * (index === 3 ? 1 : 255) / 100 : number;
    const maximum = index === 3 ? 1 : 255;
    if (!Number.isFinite(scaled) || scaled < 0 || scaled > maximum) {
      throw new Error(`Invalid CSS color for comparison: ${value}.`);
    }
    return scaled;
  });
  if (components.length === 3) components.push(1);
  return components;
}

export function compareColorCss(candidateCss, currentCss) {
  const candidate = parseDeclarations(candidateCss);
  const current = parseDeclarations(currentCss);
  const sharedNames = [...candidate.keys()].filter((name) => current.has(name)).sort(compareText);
  const candidateOnlyNames = [...candidate.keys()].filter((name) => !current.has(name)).sort(compareText);
  const currentOnlyNames = [...current.keys()].filter((name) => !candidate.has(name)).sort(compareText);
  const textualMatches = [];
  const semanticMatches = [];
  const textualDifferences = [];
  const semanticDifferences = [];

  for (const name of sharedNames) {
    const candidateValue = candidate.get(name);
    const currentValue = current.get(name);
    (candidateValue === currentValue ? textualMatches : textualDifferences).push(name);
    const left = parseCssColor(candidateValue);
    const right = parseCssColor(currentValue);
    (left.every((component, index) => component === right[index]) ? semanticMatches : semanticDifferences).push(name);
  }
  return {
    candidateDeclarations: candidate.size,
    currentDeclarations: current.size,
    sharedNames,
    textualMatchingNames: textualMatches,
    textualDifferingNames: textualDifferences,
    semanticMatchingNames: semanticMatches,
    semanticDifferingNames: semanticDifferences,
    candidateOnlyNames,
    currentOnlyNames
  };
}

export function buildFigmaWebCandidates(response, currentCss, {
  validationConfiguration,
  modeMappingsByPulseMode = {}
} = {}) {
  const normalized = normalizeLocalVariablesResponse(response);
  const collection = normalized.collections.find(({ id }) => id === PULSE_COLOR_COLLECTION_ID);
  if (!collection) throw new Error(`Color collection ${PULSE_COLOR_COLLECTION_ID} is missing.`);
  if (!modeMappingsByPulseMode || typeof modeMappingsByPulseMode !== "object" || Array.isArray(modeMappingsByPulseMode)) {
    throw new Error("Color mode mappings must be an object keyed by Pulse mode ID.");
  }
  for (const [modeId, mappings] of Object.entries(modeMappingsByPulseMode)) {
    if (!PULSE_COLOR_MODES.some((mode) => mode.id === modeId) || !mappings || typeof mappings !== "object" || Array.isArray(mappings)) {
      throw new Error(`Invalid collection mode mappings for Pulse mode ${modeId}.`);
    }
    for (const [collectionId, targetModeId] of Object.entries(mappings)) {
      const target = normalized.collections.find(({ id }) => id === collectionId);
      if (!target || typeof targetModeId !== "string" || !target.modes.some(({ id }) => id === targetModeId)) {
        throw new Error(`Invalid mode mapping for collection ${collectionId} in Pulse mode ${modeId}.`);
      }
    }
  }
  const analysis = analyzeVariableNames(normalized);
  if (
    analysis.duplicateSourceNames.some((entry) => entry.collectionId === collection.id) ||
    analysis.normalizedNameCollisions.some((entry) =>
      entry.variables.filter((variable) => variable.collectionId === collection.id).length > 1
    )
  ) {
    throw new Error("Duplicate normalized CSS token names in the color collection.");
  }
  const resolver = createColorResolver(normalized);
  const files = [];
  for (const mode of PULSE_COLOR_MODES) {
    if (!collection.modes.some(({ id }) => id === mode.id)) {
      throw new Error(`Configured color mode ${mode.id} is missing.`);
    }
    const mappings = new Map(Object.entries(modeMappingsByPulseMode[mode.id] ?? {}));
    const declarations = collection.variables.map((variable) => {
      const cssName = `--${toKebabCase(variable.name)}`;
      if (cssName === "--") throw new Error(`Variable ${variable.id} has an invalid CSS name.`);
      const { color, chain } = resolver(variable.id, mode.id, mappings);
      return {
        name: cssName,
        value: formatFigmaColor(color),
        variableId: variable.id,
        aliasChain: chain
      };
    }).sort((left, right) => compareText(left.name, right.name));
    const body = declarations.map(({ name, value }) => `  ${name}: ${value};`).join("\n");
    files.push({
      file: mode.file,
      modeId: mode.id,
      slug: mode.slug,
      css: `[data-pulse-figma-mode="${mode.slug}"] {\n${body}\n}\n`,
      declarations
    });
  }
  const light = files.find(({ modeId }) => modeId === "60796:0");
  const validation = validateExport(response, validationConfiguration);
  return {
    files,
    report: {
      validation,
      colorPrecision: "RGB channels rounded to nearest 8-bit integer; alpha preserved as a decimal, RGB-only values are opaque.",
      modes: files.map(({ file, modeId, declarations }) => ({
        file,
        modeId,
        declarationCount: declarations.length,
        aliases: declarations.filter(({ aliasChain }) => aliasChain.length > 1)
          .map(({ name, variableId, aliasChain }) => ({ name, variableId, aliasChain }))
      })),
      lightComparison: compareColorCss(light.css, currentCss)
    }
  };
}
