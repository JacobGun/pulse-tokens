import { toCamelCase } from "../core/token-core.mjs";
import { checkedColor } from "./color-model.mjs";

const CATALOG = "PulseColors.xcassets";
const MODES = [
  { modeId: "60796:0", mode: "light" },
  { modeId: "60796:3", mode: "dark" }
];

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function assetName(name) {
  if (
    typeof name !== "string" ||
    !/^[a-zA-Z0-9% _/-]+$/.test(name) ||
    name.split("/").some((part) => !part.trim())
  ) {
    throw new Error("Invalid XCAssets source name.");
  }
  const parts = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (parts.length === 0 || !/^[a-zA-Z]/.test(parts[0])) {
    throw new Error("Invalid XCAssets source name.");
  }
  const identifier = toCamelCase(name);
  if (
    !/^[a-zA-Z][a-zA-Z0-9]*$/.test(identifier) ||
    /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(identifier) ||
    identifier.length + ".colorset".length > 255
  ) {
    throw new Error("Invalid or unsafe XCAssets asset name.");
  }
  return identifier;
}

function component(value) {
  const text = String(value);
  if (!text.includes("e")) return text.includes(".") ? text : `${text}.0`;
  const [mantissa, exponentText] = text.split("e");
  const exponent = Number(exponentText);
  const [integer, fraction = ""] = mantissa.split(".");
  const digits = integer + fraction;
  const decimalPosition = integer.length + exponent;
  if (decimalPosition <= 0) return `0.${"0".repeat(-decimalPosition)}${digits}`;
  if (decimalPosition >= digits.length) return `${digits}${"0".repeat(decimalPosition - digits.length)}.0`;
  return `${digits.slice(0, decimalPosition)}.${digits.slice(decimalPosition)}`;
}

function assetColor(token) {
  if (!token.color || !Object.hasOwn(token.color, "a")) {
    throw new Error("Missing XCAssets alpha component.");
  }
  const { r, g, b, a } = checkedColor(token.color, [token.variableId]);
  return {
    "color-space": "srgb",
    components: { red: component(r), green: component(g), blue: component(b), alpha: component(a) }
  };
}

function selectedTheme(model, { modeId, mode }) {
  const matches = model.themes.filter((theme) => theme.modeId === modeId);
  if (matches.length !== 1 || matches[0].mode !== mode || matches[0].contrast !== "default") {
    throw new Error(`Missing or ambiguous XCAssets ${mode} default theme.`);
  }
  const theme = matches[0];
  if (!Array.isArray(theme.colors) || !theme.roles || typeof theme.roles !== "object" || Array.isArray(theme.roles)) {
    throw new Error(`Invalid XCAssets ${mode} theme.`);
  }
  const colors = new Map();
  for (const token of theme.colors) {
    if (typeof token?.variableId !== "string" || !token.variableId || colors.has(token.variableId)) {
      throw new Error(`Invalid or duplicate XCAssets ${mode} color identity.`);
    }
    colors.set(token.variableId, token);
  }
  return { theme, colors };
}

export function renderIosXcassetsCandidate(model) {
  if (!Array.isArray(model?.themes)) throw new Error("XCAssets color model must contain themes.");
  const [light, dark] = MODES.map((mode) => selectedTheme(model, mode));
  if (light.colors.size === 0 || light.colors.size !== dark.colors.size) {
    throw new Error("XCAssets light and dark colors must be complete.");
  }
  for (const [id, token] of light.colors) {
    const other = dark.colors.get(id);
    if (!other || token.name !== other.name || token.collectionId !== other.collectionId) {
      throw new Error(`Missing or inconsistent XCAssets dark color for ${id}.`);
    }
  }
  const lightRoles = Object.keys(light.theme.roles).sort(compareText);
  const darkRoles = Object.keys(dark.theme.roles).sort(compareText);
  if (
    lightRoles.length !== darkRoles.length ||
    lightRoles.some((role, index) => role !== darkRoles[index] ||
      typeof light.theme.roles[role] !== "string" || !light.theme.roles[role] ||
      light.theme.roles[role] !== dark.theme.roles[role] ||
      !light.colors.has(light.theme.roles[role]) || !dark.colors.has(light.theme.roles[role]))
  ) {
    throw new Error("Missing or inconsistent XCAssets semantic role mapping.");
  }

  const entries = [];
  const names = new Set();
  function addEntry(name, variableId, role = null) {
    const identifier = assetName(name);
    const key = identifier.toLowerCase();
    if (names.has(key)) throw new Error(`Duplicate XCAssets asset name ${identifier}.`);
    names.add(key);
    entries.push({ identifier, variableId, role });
  }
  for (const token of light.colors.values()) addEntry(token.name, token.variableId);
  for (const role of lightRoles) addEntry(role, light.theme.roles[role], role);
  entries.sort((left, right) => compareText(left.identifier, right.identifier));

  const files = [{
    path: `${CATALOG}/Contents.json`,
    content: `${JSON.stringify({ info: { author: "xcode", version: 1 } }, null, 2)}\n`
  }];
  const assets = entries.map(({ identifier, variableId, role }) => {
    const tokens = [light.colors.get(variableId), dark.colors.get(variableId)];
    const colors = tokens.map((token, index) => ({
      idiom: "universal",
      ...(index === 1 ? { appearances: [{ appearance: "luminosity", value: "dark" }] } : {}),
      color: assetColor(token)
    }));
    files.push({
      path: `${CATALOG}/${identifier}.colorset/Contents.json`,
      content: `${JSON.stringify({ colors, info: { author: "xcode", version: 1 } }, null, 2)}\n`
    });
    return {
      assetName: identifier,
      role,
      variableId,
      collectionId: tokens[0].collectionId,
      sourceName: tokens[0].name,
      appearances: [light, dark].map(({ theme }, index) => ({
        themeId: theme.id,
        modeId: theme.modeId,
        collectionModeSelections: Object.fromEntries(
          Object.entries(theme.collectionModeSelections).sort(([left], [right]) => compareText(left, right))
        ),
        aliasChain: [...tokens[index].aliasChain],
        provenance: tokens[index].provenance.map((entry) => ({ ...entry })),
        resolvedColor: { ...tokens[index].color }
      }))
    };
  });
  return { files, report: { source: { ...model.source }, assets } };
}
