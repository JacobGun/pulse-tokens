import { toAndroidName } from "../core/token-core.mjs";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";
import { normalizeLocalVariablesResponse } from "./normalizer.mjs";
import { buildPulseColorModel, checkedColor } from "./color-model.mjs";

export const ANDROID_VIEW_FILES = Object.freeze([
  { mode: "light", contrast: "default", directory: "values", file: "colors.generated.xml", prefix: "" },
  { mode: "light", contrast: "medium", directory: "values", file: "colors.mc.generated.xml", prefix: "mc_" },
  { mode: "light", contrast: "high", directory: "values", file: "colors.hc.generated.xml", prefix: "hc_" },
  { mode: "dark", contrast: "default", directory: "values-night", file: "colors.generated.xml", prefix: "" },
  { mode: "dark", contrast: "medium", directory: "values-night", file: "colors.mc.generated.xml", prefix: "mc_" },
  { mode: "dark", contrast: "high", directory: "values-night", file: "colors.hc.generated.xml", prefix: "hc_" }
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function formatAndroidColor(value) {
  const { r, g, b, a } = checkedColor(value, ["literal"]);
  const byte = (channel) => Math.round(channel * 255).toString(16).padStart(2, "0").toUpperCase();
  return `#${byte(a)}${byte(r)}${byte(g)}${byte(b)}`;
}

function resourceName(name, prefix) {
  const normalized = toAndroidName(name);
  const result = `${prefix}${normalized}`;
  if (!normalized || !/^[a-z][a-z0-9_]*$/.test(result)) {
    throw new Error(`Invalid Android resource name for ${JSON.stringify(name)}.`);
  }
  return result;
}

export function buildAndroidViewsCandidates(response, {
  validationConfiguration,
  modeMappingsByPulseMode = {},
  requiredRoles = [],
  roleMappings = {}
} = {}) {
  const validation = validateExport(response, validationConfiguration);
  const normalized = normalizeLocalVariablesResponse(response);
  const model = buildPulseColorModel(normalized, {
    modeMappingsByPulseMode,
    requiredRoles,
    roleMappings
  });
  return renderAndroidViewsCandidates(model, validation);
}

export function renderAndroidViewsCandidates(model, validation) {
  const namesByDirectory = new Map();
  const modes = [];
  const files = ANDROID_VIEW_FILES.map(({ mode, contrast, directory, file, prefix }) => {
    const theme = model.themes.find((candidate) =>
      candidate.mode === mode && candidate.contrast === contrast
    );
    if (!theme) throw new Error(`Missing Android candidate theme ${mode}/${contrast}.`);
    const used = namesByDirectory.get(directory) ?? new Set();
    namesByDirectory.set(directory, used);
    const colorsById = new Map(theme.colors.map((color) => [color.variableId, color]));
    const resources = [];

    function addResource(name, token, role = null) {
      if (used.has(name)) throw new Error(`Duplicate Android resource name ${name} in ${directory}.`);
      used.add(name);
      resources.push({
        resourceName: name,
        role,
        variableId: token.variableId,
        collectionId: token.collectionId,
        sourceName: token.name,
        selectedModeId: theme.modeId,
        aliasChain: token.aliasChain,
        provenance: token.provenance,
        resolvedColor: token.color,
        value: formatAndroidColor(token.color)
      });
    }

    for (const token of theme.colors) {
      addResource(resourceName(token.name, prefix), token);
    }
    for (const [role, variableId] of Object.entries(theme.roles)) {
      const token = colorsById.get(variableId);
      if (!token) throw new Error(`Missing color for semantic role ${role}.`);
      addResource(resourceName(role, `${prefix}ascom_`), token, role);
    }
    resources.sort((left, right) => compareText(left.resourceName, right.resourceName));
    const declarations = resources.map(({ resourceName: name, value }) =>
      `  <color name="${name}">${value}</color>`
    ).join("\n");
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<resources>\n${declarations}\n</resources>\n`;
    modes.push({
      themeId: theme.id,
      mode,
      contrast,
      modeId: theme.modeId,
      collectionModeSelections: theme.collectionModeSelections,
      directory,
      file,
      resources
    });
    return { directory, file, xml };
  });
  return { files, report: { validation, modes } };
}
