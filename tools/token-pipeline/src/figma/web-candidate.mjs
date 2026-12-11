import { toKebabCase } from "../core/token-core.mjs";
import { normalizeLocalVariablesResponse } from "./normalizer.mjs";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";
import {
  buildPulseColorModel,
  checkedColor
} from "./color-model.mjs";

export { createColorResolver, PULSE_COLOR_COLLECTION_ID } from "./color-model.mjs";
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

export function formatFigmaColor(value) {
  const color = checkedColor(value, ["literal"]);
  const channels = [color.r, color.g, color.b].map((channel) => Math.round(channel * 255));
  if (color.a === 1) {
    return `#${channels.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
  }
  return `rgba(${channels.join(", ")}, ${color.a})`;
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
  const model = buildPulseColorModel(normalized, {
    modeMappingsByPulseMode,
    requiredRoles: [],
    roleMappings: {}
  });
  const validation = validateExport(response, validationConfiguration);
  return renderFigmaWebCandidates(model, currentCss, validation);
}

export function renderFigmaWebCandidates(model, currentCss, validation) {
  const files = [];
  for (const mode of PULSE_COLOR_MODES) {
    const theme = model.themes.find(({ modeId }) => modeId === mode.id);
    const declarations = theme.colors.map(({ name, variableId, color, aliasChain }) => {
      const cssName = `--${toKebabCase(name)}`;
      return {
        name: cssName,
        value: formatFigmaColor(color),
        variableId,
        aliasChain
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
