function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function tokenValue(token) {
  return token?.value ?? token?.$value ?? token?.original?.value ?? token?.original?.$value;
}

export function tokenType(token) {
  return token?.type ?? token?.$type ?? token?.original?.type ?? token?.original?.$type;
}

export function isTokenLeaf(node) {
  if (!isObject(node)) return false;
  return (
    Object.prototype.hasOwnProperty.call(node, "value") ||
    Object.prototype.hasOwnProperty.call(node, "$value") ||
    Object.prototype.hasOwnProperty.call(node, "type") ||
    Object.prototype.hasOwnProperty.call(node, "$type")
  );
}

export function flattenTokens(input, pathParts = [], out = []) {
  if (Array.isArray(input)) {
    input.forEach((entry, index) => {
      flattenTokens(entry, [...pathParts, String(index)], out);
    });
    return out;
  }

  if (!isObject(input)) {
    return out;
  }

  if (isTokenLeaf(input)) {
    out.push({
      ...input,
      path: [...pathParts],
      name: pathParts.join("_")
    });
    return out;
  }

  for (const [key, value] of Object.entries(input)) {
    if (key.startsWith("$")) continue;
    flattenTokens(value, [...pathParts, key], out);
  }

  return out;
}

export function normalizeTokenName(tokenOrName) {
  const raw =
    typeof tokenOrName === "string"
      ? tokenOrName
      : Array.isArray(tokenOrName?.path) && tokenOrName.path.length > 0
        ? tokenOrName.path.join("_")
        : String(tokenOrName?.name ?? "");

  return String(raw)
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
}

export function toKebabCase(tokenOrName) {
  return normalizeTokenName(tokenOrName).replace(/_/g, "-");
}

export function toAndroidName(tokenOrName) {
  return normalizeTokenName(tokenOrName);
}

export function toCamelCase(value) {
  const parts = String(value)
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);

  if (parts.length === 0) return "token";

  const camel = parts
    .map((part, index) =>
      index === 0
        ? part.charAt(0).toLowerCase() + part.slice(1)
        : part.charAt(0).toUpperCase() + part.slice(1)
    )
    .join("");

  return /^[0-9]/.test(camel) ? `_${camel}` : camel;
}

export function toPascalCase(value) {
  const parts = String(value)
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);

  if (parts.length === 0) return "Token";

  const pascal = parts
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");

  return /^[0-9]/.test(pascal) ? `_${pascal}` : pascal;
}

export function canonicalRoleName(name) {
  return normalizeTokenName(name)
    .replace(/^md_sys_color_/, "schemes_")
    .replace(/^sys_color_/, "schemes_")
    .replace(/^scheme_/, "schemes_");
}

export function tokenAliases(token) {
  const normalized = normalizeTokenName(token);
  const aliases = new Set();
  aliases.add(normalized);
  aliases.add(canonicalRoleName(normalized));

  if (normalized.startsWith("schemes_")) {
    aliases.add(normalized.replace(/^schemes_/, "md_sys_color_"));
    aliases.add(normalized.replace(/^schemes_/, "sys_color_"));
  }

  if (normalized.startsWith("md_sys_color_")) {
    aliases.add(normalized.replace(/^md_sys_color_/, "schemes_"));
    aliases.add(normalized.replace(/^md_sys_color_/, "sys_color_"));
  }

  if (normalized.startsWith("sys_color_")) {
    aliases.add(normalized.replace(/^sys_color_/, "schemes_"));
    aliases.add(normalized.replace(/^sys_color_/, "md_sys_color_"));
  }

  const parts = normalized.split("_").filter(Boolean);
  if (parts.length > 0) {
    aliases.add(parts[parts.length - 1]);
  }

  return [...aliases].filter(Boolean);
}

export function isColorToken(token) {
  const type = tokenType(token);
  const value = tokenValue(token);

  if (type === "color") return true;

  if (typeof value === "string") {
    const v = value.trim().toLowerCase();
    return (
      v.startsWith("#") ||
      v.startsWith("rgb(") ||
      v.startsWith("rgba(") ||
      v.startsWith("hsl(") ||
      v.startsWith("hsla(") ||
      v === "transparent" ||
      v === "black" ||
      v === "white" ||
      v === "red" ||
      v === "green" ||
      v === "blue" ||
      v === "yellow" ||
      v === "cyan" ||
      v === "magenta" ||
      v === "gray" ||
      v === "grey" ||
      v === "lightgray" ||
      v === "lightgrey" ||
      v === "darkgray" ||
      v === "darkgrey"
    );
  }

  return false;
}

export function isDimensionToken(token) {
  const type = tokenType(token);
  const value = tokenValue(token);

  if (
    type === "dimension" ||
    type === "spacing" ||
    type === "borderRadius" ||
    type === "fontSize" ||
    type === "lineHeight" ||
    type === "sizing"
  ) {
    return true;
  }

  if (typeof value === "number") return true;

  if (typeof value === "string") {
    return /^-?\d+(\.\d+)?(px|dp|sp|rem|em|pt)?$/i.test(value.trim());
  }

  return false;
}

export function isTypographyToken(token) {
  const type = tokenType(token);
  const normalized = normalizeTokenName(token);
  return (
    type === "typography" ||
    normalized.includes("typography") ||
    normalized.includes("font_") ||
    normalized.includes("_font") ||
    normalized.includes("line_height") ||
    normalized.includes("font_size")
  );
}

export function ensureHexColor(value) {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v.startsWith("#")) return null;

  const raw = v.slice(1);

  if (raw.length === 3) {
    return `#${raw
      .split("")
      .map((ch) => `${ch}${ch}`)
      .join("")
      .toUpperCase()}`;
  }

  if (raw.length === 4) {
    return `#${raw
      .split("")
      .map((ch) => `${ch}${ch}`)
      .join("")
      .toUpperCase()}`;
  }

  if (raw.length === 6 || raw.length === 8) {
    return `#${raw.toUpperCase()}`;
  }

  return null;
}

function clampByte(value) {
  return Math.max(0, Math.min(255, Math.round(value)));
}

function componentToHex(value) {
  return clampByte(value).toString(16).padStart(2, "0").toUpperCase();
}

function parsePercentageOrNumber(input, max = 255) {
  const raw = String(input).trim();

  if (raw.endsWith("%")) {
    const num = Number(raw.slice(0, -1));
    if (!Number.isFinite(num)) return null;
    return (num / 100) * max;
  }

  const num = Number(raw);
  if (!Number.isFinite(num)) return null;
  return num;
}

function parseRgbChannel(input) {
  const raw = String(input).trim();

  if (raw.endsWith("%")) {
    const value = Number(raw.slice(0, -1));
    if (!Number.isFinite(value)) return null;
    return clampByte((value / 100) * 255);
  }

  const value = Number(raw);
  if (!Number.isFinite(value)) return null;
  return clampByte(value);
}

function parseAlphaChannel(input) {
  const raw = String(input).trim();

  if (raw.endsWith("%")) {
    const value = Number(raw.slice(0, -1));
    if (!Number.isFinite(value)) return null;
    return clampByte((value / 100) * 255);
  }

  const value = Number(raw);
  if (!Number.isFinite(value)) return null;

  if (value <= 1) {
    return clampByte(value * 255);
  }

  return clampByte(value);
}

function hueToRgb(p, q, t) {
  let tt = t;
  if (tt < 0) tt += 1;
  if (tt > 1) tt -= 1;
  if (tt < 1 / 6) return p + (q - p) * 6 * tt;
  if (tt < 1 / 2) return q;
  if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
  return p;
}

function hslToRgb(h, s, l) {
  const hh = (((h % 360) + 360) % 360) / 360;
  const ss = Math.max(0, Math.min(1, s));
  const ll = Math.max(0, Math.min(1, l));

  if (ss === 0) {
    const gray = clampByte(ll * 255);
    return { r: gray, g: gray, b: gray };
  }

  const q = ll < 0.5 ? ll * (1 + ss) : ll + ss - ll * ss;
  const p = 2 * ll - q;

  return {
    r: clampByte(hueToRgb(p, q, hh + 1 / 3) * 255),
    g: clampByte(hueToRgb(p, q, hh) * 255),
    b: clampByte(hueToRgb(p, q, hh - 1 / 3) * 255)
  };
}

const NAMED_COLORS = {
  transparent: { r: 0, g: 0, b: 0, a: 0 },
  black: { r: 0, g: 0, b: 0, a: 255 },
  white: { r: 255, g: 255, b: 255, a: 255 },
  red: { r: 255, g: 0, b: 0, a: 255 },
  green: { r: 0, g: 128, b: 0, a: 255 },
  blue: { r: 0, g: 0, b: 255, a: 255 },
  yellow: { r: 255, g: 255, b: 0, a: 255 },
  cyan: { r: 0, g: 255, b: 255, a: 255 },
  magenta: { r: 255, g: 0, b: 255, a: 255 },
  gray: { r: 128, g: 128, b: 128, a: 255 },
  grey: { r: 128, g: 128, b: 128, a: 255 },
  lightgray: { r: 211, g: 211, b: 211, a: 255 },
  lightgrey: { r: 211, g: 211, b: 211, a: 255 },
  darkgray: { r: 169, g: 169, b: 169, a: 255 },
  darkgrey: { r: 169, g: 169, b: 169, a: 255 }
};

export function parseColorToRgba(value) {
  if (typeof value !== "string") return null;

  const input = value.trim().toLowerCase();
  if (!input) return null;

  if (Object.prototype.hasOwnProperty.call(NAMED_COLORS, input)) {
    return { ...NAMED_COLORS[input] };
  }

  if (input.startsWith("#")) {
    const raw = input.slice(1);
    if (!/^[0-9a-f]+$/i.test(raw)) return null;

    if (raw.length === 3) {
      const r = parseInt(raw[0] + raw[0], 16);
      const g = parseInt(raw[1] + raw[1], 16);
      const b = parseInt(raw[2] + raw[2], 16);
      return { r, g, b, a: 255 };
    }

    if (raw.length === 4) {
      const r = parseInt(raw[0] + raw[0], 16);
      const g = parseInt(raw[1] + raw[1], 16);
      const b = parseInt(raw[2] + raw[2], 16);
      const a = parseInt(raw[3] + raw[3], 16);
      return { r, g, b, a };
    }

    if (raw.length === 6) {
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      return { r, g, b, a: 255 };
    }

    if (raw.length === 8) {
      // Assume CSS/Figma style #RRGGBBAA
      const r = parseInt(raw.slice(0, 2), 16);
      const g = parseInt(raw.slice(2, 4), 16);
      const b = parseInt(raw.slice(4, 6), 16);
      const a = parseInt(raw.slice(6, 8), 16);
      return { r, g, b, a };
    }

    return null;
  }

  const rgbMatch = input.match(/^rgba?\((.+)\)$/);
  if (rgbMatch) {
    const parts = rgbMatch[1].split(",").map((x) => x.trim());
    if (parts.length !== 3 && parts.length !== 4) return null;

    const r = parseRgbChannel(parts[0]);
    const g = parseRgbChannel(parts[1]);
    const b = parseRgbChannel(parts[2]);
    const a = parts.length === 4 ? parseAlphaChannel(parts[3]) : 255;

    if ([r, g, b, a].some((v) => v === null)) return null;
    return { r, g, b, a };
  }

  const hslMatch = input.match(/^hsla?\((.+)\)$/);
  if (hslMatch) {
    const parts = rgbMatchSafeSplit(hslMatch[1]);
    if (parts.length !== 3 && parts.length !== 4) return null;

    const h = Number(parts[0].replace(/deg$/i, ""));
    const sRaw = parsePercentageOrNumber(parts[1], 1);
    const lRaw = parsePercentageOrNumber(parts[2], 1);
    const a = parts.length === 4 ? parseAlphaChannel(parts[3]) : 255;

    if (!Number.isFinite(h) || sRaw === null || lRaw === null || a === null) return null;

    const rgb = hslToRgb(h, Number(sRaw), Number(lRaw));
    return { ...rgb, a };
  }

  return null;
}

function rgbMatchSafeSplit(value) {
  return String(value)
    .split(",")
    .map((x) => x.trim());
}

export function colorToCssHex(value, fallback = "#000000") {
  const rgba = parseColorToRgba(value) ?? parseColorToRgba(fallback);
  if (!rgba) return "#000000";

  const { r, g, b, a } = rgba;

  if (a === 255) {
    return `#${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}`;
  }

  // CSS 8-digit hex = RRGGBBAA
  return `#${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}${componentToHex(a)}`;
}

export function colorToAndroidHex(value, fallback = "#000000") {
  const rgba = parseColorToRgba(value) ?? parseColorToRgba(fallback);
  if (!rgba) return "#FF000000";

  const { r, g, b, a } = rgba;

  if (a === 255) {
    return `#${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}`;
  }

  // Android/Compose ARGB = AARRGGBB
  return `#${componentToHex(a)}${componentToHex(r)}${componentToHex(g)}${componentToHex(b)}`;
}

export function hexToComposeColor(value, fallback = "#000000") {
  const androidHex = colorToAndroidHex(value, fallback).slice(1).toUpperCase();

  if (androidHex.length === 6) {
    return `Color(0xFF${androidHex})`;
  }

  if (androidHex.length === 8) {
    return `Color(0x${androidHex})`;
  }

  return "Color(0xFF000000)";
}

export function hexToSwiftUIColorInit(value, fallback = "#000000") {
  return `AscomHexColor("${colorToAndroidHex(value, fallback)}")`;
}

export function hexToCSharpHex(value, fallback = "#000000") {
  return colorToAndroidHex(value, fallback);
}

export function dimensionToCss(value) {
  if (typeof value === "number") return `${value}px`;
  if (typeof value !== "string") return String(value);

  const trimmed = value.trim();
  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `${trimmed}px`;
  }
  return trimmed;
}

export function dimensionToAndroid(value, type = "dimension") {
  const defaultUnit =
    type === "fontSize" || type === "lineHeight" ? "sp" : "dp";

  if (typeof value === "number") {
    return `${value}${defaultUnit}`;
  }

  if (typeof value !== "string") return `0${defaultUnit}`;

  const trimmed = value.trim();

  const direct = trimmed.match(/^(-?\d+(\.\d+)?)(dp|sp)$/i);
  if (direct) {
    return `${direct[1]}${direct[3].toLowerCase()}`;
  }

  const pxMatch = trimmed.match(/^(-?\d+(\.\d+)?)px$/i);
  if (pxMatch) {
    return `${pxMatch[1]}${defaultUnit}`;
  }

  const remMatch = trimmed.match(/^(-?\d+(\.\d+)?)rem$/i);
  if (remMatch) {
    const computed = Number(remMatch[1]) * 16;
    return `${computed}${defaultUnit}`;
  }

  const emMatch = trimmed.match(/^(-?\d+(\.\d+)?)em$/i);
  if (emMatch) {
    const computed = Number(emMatch[1]) * 16;
    return `${computed}${defaultUnit}`;
  }

  const ptMatch = trimmed.match(/^(-?\d+(\.\d+)?)pt$/i);
  if (ptMatch) {
    return `${ptMatch[1]}${defaultUnit}`;
  }

  if (/^-?\d+(\.\d+)?$/.test(trimmed)) {
    return `${trimmed}${defaultUnit}`;
  }

  return `0${defaultUnit}`;
}

export function dimensionToKotlinDp(value) {
  if (typeof value === "number") return `${value}.dp`;

  if (typeof value !== "string") return "0.dp";

  const trimmed = value.trim();

  const pxMatch = trimmed.match(/^(-?\d+(\.\d+)?)px$/i);
  if (pxMatch) return `${pxMatch[1]}.dp`;

  const remMatch = trimmed.match(/^(-?\d+(\.\d+)?)rem$/i);
  if (remMatch) return `${Number(remMatch[1]) * 16}.dp`;

  const emMatch = trimmed.match(/^(-?\d+(\.\d+)?)em$/i);
  if (emMatch) return `${Number(emMatch[1]) * 16}.dp`;

  const direct = trimmed.match(/^(-?\d+(\.\d+)?)/);
  if (!direct) return "0.dp";
  return `${direct[1]}.dp`;
}

export function escapeXml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

export function stableSortObject(value) {
  if (Array.isArray(value)) {
    return value.map(stableSortObject);
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort((a, b) => a.localeCompare(b))
        .map((key) => [key, stableSortObject(value[key])])
    );
  }

  return value;
}

export function stableJson(value) {
  return JSON.stringify(stableSortObject(value), null, 2);
}
