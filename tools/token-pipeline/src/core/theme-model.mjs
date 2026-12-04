import path from "node:path";
import {
  flattenTokens,
  normalizeTokenName,
  tokenValue,
  tokenType,
  isColorToken,
  isDimensionToken,
  isTypographyToken,
  tokenAliases,
  canonicalRoleName,
  colorToCssHex,
  parseColorToRgba,
  toKebabCase
} from "./token-core.mjs";

export const DIAGNOSTIC_CATEGORIES = [
  "unresolvedReferences",
  "circularReferences",
  "invalidColors",
  "roleFallbacks",
  "emittedFallbackColors"
];

const SAFE_FALLBACK_COLOR = "#000000";

function createDiagnostics() {
  return Object.fromEntries(
    DIAGNOSTIC_CATEGORIES.map((category) => [category, []])
  );
}

function diagnosticSortKey(entry) {
  return [
    entry.token ?? "",
    entry.role ?? "",
    entry.reference ?? "",
    entry.value ?? "",
    entry.fallback ?? "",
    entry.resolvedTo ?? "",
    entry.reason ?? ""
  ].join("\u0000");
}

function sortDiagnostics(diagnostics) {
  for (const category of DIAGNOSTIC_CATEGORIES) {
    diagnostics[category].sort((a, b) => {
      const left = diagnosticSortKey(a);
      const right = diagnosticSortKey(b);
      return left < right ? -1 : left > right ? 1 : 0;
    });
  }
  return diagnostics;
}

export function hasTokenDiagnostics(diagnostics) {
  return DIAGNOSTIC_CATEGORIES.some(
    (category) => diagnostics?.[category]?.length > 0
  );
}

const ROLE_CANDIDATES = {
  primary: ["schemes_primary", "md_sys_color_primary", "sys_color_primary", "primary"],
  onPrimary: ["schemes_on_primary", "md_sys_color_on_primary", "sys_color_on_primary", "on_primary"],
  primaryContainer: ["schemes_primary_container", "md_sys_color_primary_container", "sys_color_primary_container", "primary_container"],
  onPrimaryContainer: ["schemes_on_primary_container", "md_sys_color_on_primary_container", "sys_color_on_primary_container", "on_primary_container"],
  secondary: ["schemes_secondary", "md_sys_color_secondary", "sys_color_secondary", "secondary"],
  onSecondary: ["schemes_on_secondary", "md_sys_color_on_secondary", "sys_color_on_secondary", "on_secondary"],
  secondaryContainer: ["schemes_secondary_container", "md_sys_color_secondary_container", "sys_color_secondary_container", "secondary_container"],
  onSecondaryContainer: ["schemes_on_secondary_container", "md_sys_color_on_secondary_container", "sys_color_on_secondary_container", "on_secondary_container"],
  tertiary: ["schemes_tertiary", "md_sys_color_tertiary", "sys_color_tertiary", "tertiary"],
  onTertiary: ["schemes_on_tertiary", "md_sys_color_on_tertiary", "sys_color_on_tertiary", "on_tertiary"],
  tertiaryContainer: ["schemes_tertiary_container", "md_sys_color_tertiary_container", "sys_color_tertiary_container", "tertiary_container"],
  onTertiaryContainer: ["schemes_on_tertiary_container", "md_sys_color_on_tertiary_container", "sys_color_on_tertiary_container", "on_tertiary_container"],
  error: ["schemes_error", "md_sys_color_error", "sys_color_error", "error"],
  onError: ["schemes_on_error", "md_sys_color_on_error", "sys_color_on_error", "on_error"],
  errorContainer: ["schemes_error_container", "md_sys_color_error_container", "sys_color_error_container", "error_container"],
  onErrorContainer: ["schemes_on_error_container", "md_sys_color_on_error_container", "sys_color_on_error_container", "on_error_container"],
  background: ["schemes_background", "md_sys_color_background", "sys_color_background", "background"],
  onBackground: ["schemes_on_background", "md_sys_color_on_background", "sys_color_on_background", "on_background"],
  surface: ["schemes_surface", "md_sys_color_surface", "sys_color_surface", "surface"],
  onSurface: ["schemes_on_surface", "md_sys_color_on_surface", "sys_color_on_surface", "on_surface"],
  surfaceVariant: ["schemes_surface_variant", "md_sys_color_surface_variant", "sys_color_surface_variant", "surface_variant"],
  onSurfaceVariant: ["schemes_on_surface_variant", "md_sys_color_on_surface_variant", "sys_color_on_surface_variant", "on_surface_variant"],
  outline: ["schemes_outline", "md_sys_color_outline", "sys_color_outline", "outline"]
};

const ROLE_FALLBACKS = {
  primary: ["secondary", "tertiary", "surface"],
  onPrimary: ["onBackground", "onSurface"],
  primaryContainer: ["primary", "surfaceVariant", "surface"],
  onPrimaryContainer: ["onPrimary", "onSurface", "onBackground"],
  secondary: ["primary", "tertiary", "surface"],
  onSecondary: ["onPrimary", "onSurface", "onBackground"],
  secondaryContainer: ["secondary", "primaryContainer", "surfaceVariant"],
  onSecondaryContainer: ["onSecondary", "onPrimaryContainer", "onSurface"],
  tertiary: ["secondary", "primary", "surface"],
  onTertiary: ["onSecondary", "onPrimary", "onSurface"],
  tertiaryContainer: ["tertiary", "secondaryContainer", "surfaceVariant"],
  onTertiaryContainer: ["onTertiary", "onSecondaryContainer", "onSurface"],
  error: ["primary", "secondary"],
  onError: ["onPrimary", "onSecondary", "onSurface"],
  errorContainer: ["error", "primaryContainer", "surfaceVariant"],
  onErrorContainer: ["onError", "onPrimaryContainer", "onSurface"],
  background: ["surface", "surfaceVariant", "primaryContainer"],
  onBackground: ["onSurface", "onSurfaceVariant", "onPrimaryContainer"],
  surface: ["background", "surfaceVariant", "primaryContainer"],
  onSurface: ["onBackground", "onSurfaceVariant", "onPrimary"],
  surfaceVariant: ["surface", "background", "secondaryContainer"],
  onSurfaceVariant: ["onSurface", "onBackground", "onSecondaryContainer"],
  outline: ["onSurfaceVariant", "onSurface"]
};

function buildNameLookup(tokens) {
  const direct = new Map();
  const aliases = new Map();

  for (const token of tokens) {
    const normalized = normalizeTokenName(token);
    direct.set(normalized, normalized);

    for (const alias of tokenAliases(token)) {
      if (!aliases.has(alias)) {
        aliases.set(alias, normalized);
      }
    }
  }

  return { direct, aliases };
}

function findBestDirectMatch(lookup, candidateNames) {
  for (const candidate of candidateNames) {
    const canonical = canonicalRoleName(candidate);

    if (lookup.direct.has(canonical)) {
      return lookup.direct.get(canonical);
    }

    if (lookup.aliases.has(canonical)) {
      return lookup.aliases.get(canonical);
    }

    for (const [name, resolved] of lookup.direct.entries()) {
      if (name === canonical || name.endsWith(`_${canonical}`)) {
        return resolved;
      }
    }
  }

  return null;
}

function findSafeDefaultColorName(tokens) {
  const colorTokens = tokens.filter(isColorToken);
  const lookup = buildNameLookup(colorTokens);

  const preferred = [
    "schemes_surface",
    "schemes_background",
    "schemes_surface_variant",
    "schemes_primary"
  ];

  const direct = findBestDirectMatch(lookup, preferred);
  if (direct) return direct;

  const first = colorTokens[0];
  return first ? normalizeTokenName(first) : null;
}

function resolveRole(
  role,
  lookup,
  safeDefault,
  cache,
  resolving,
  diagnostics,
  themeId,
  tokenByName
) {
  if (cache.has(role)) return cache.get(role);
  if (resolving.has(role)) return safeDefault;

  resolving.add(role);

  const direct = findBestDirectMatch(lookup, ROLE_CANDIDATES[role] ?? [role]);
  if (direct) {
    cache.set(role, direct);
    resolving.delete(role);
    return direct;
  }

  let resolvedTo = null;
  let fallback = null;
  for (const fallbackRole of ROLE_FALLBACKS[role] ?? []) {
    const resolved = resolveRole(
      fallbackRole,
      lookup,
      safeDefault,
      cache,
      resolving,
      diagnostics,
      themeId,
      tokenByName
    );
    if (resolved) {
      resolvedTo = resolved;
      fallback = fallbackRole;
      break;
    }
  }

  if (!resolvedTo && safeDefault) {
    resolvedTo = safeDefault;
    fallback = "safeDefaultColorName";
  }

  const resolvedToken = resolvedTo ? tokenByName.get(resolvedTo) : null;
  diagnostics.roleFallbacks.push({
    themeId,
    role,
    reference: (ROLE_CANDIDATES[role] ?? [role]).join("|"),
    fallback,
    resolvedTo,
    value: resolvedToken?.resolvedValue ?? resolvedToken?.value ?? null
  });

  cache.set(role, resolvedTo);
  resolving.delete(role);
  return resolvedTo;
}

function buildRoleMap(tokens, themeId, diagnostics) {
  const colorTokens = tokens.filter(isColorToken);
  const lookup = buildNameLookup(colorTokens);
  const safeDefault = findSafeDefaultColorName(tokens);
  const cache = new Map();
  const tokenByName = new Map(
    colorTokens.map((token) => [normalizeTokenName(token), token])
  );
  const resolve = (role) =>
    resolveRole(
      role,
      lookup,
      safeDefault,
      cache,
      new Set(),
      diagnostics,
      themeId,
      tokenByName
    );

  return {
    safeDefault,
    roles: {
      primary: resolve("primary"),
      onPrimary: resolve("onPrimary"),
      primaryContainer: resolve("primaryContainer"),
      onPrimaryContainer: resolve("onPrimaryContainer"),
      secondary: resolve("secondary"),
      onSecondary: resolve("onSecondary"),
      secondaryContainer: resolve("secondaryContainer"),
      onSecondaryContainer: resolve("onSecondaryContainer"),
      tertiary: resolve("tertiary"),
      onTertiary: resolve("onTertiary"),
      tertiaryContainer: resolve("tertiaryContainer"),
      onTertiaryContainer: resolve("onTertiaryContainer"),
      error: resolve("error"),
      onError: resolve("onError"),
      errorContainer: resolve("errorContainer"),
      onErrorContainer: resolve("onErrorContainer"),
      background: resolve("background"),
      onBackground: resolve("onBackground"),
      surface: resolve("surface"),
      onSurface: resolve("onSurface"),
      surfaceVariant: resolve("surfaceVariant"),
      onSurfaceVariant: resolve("onSurfaceVariant"),
      outline: resolve("outline")
    }
  };
}

function buildTokenLookup(flatTokens) {
  const lookup = new Map();

  for (const token of flatTokens) {
    const normalized = normalizeTokenName(token);
    lookup.set(normalized, token);

    const pathVariant = normalizeTokenName(token.path.join("."));
    lookup.set(pathVariant, token);

    const pathVariantSlash = normalizeTokenName(token.path.join("/"));
    lookup.set(pathVariantSlash, token);
  }

  return lookup;
}

function extractReferenceName(value) {
  if (typeof value !== "string") return null;

  const trimmed = value.trim();

  const exactRef = trimmed.match(/^\{([^}]+)\}$/);
  if (!exactRef) return null;

  return normalizeTokenName(exactRef[1]);
}

function resolveAnyValue(
  value,
  lookup,
  diagnostics,
  themeId,
  tokenName,
  stack = [],
  chain = []
) {
  if (typeof value !== "string") return value;

  const refName = extractReferenceName(value);
  if (!refName) return value;

  if (stack.includes(refName)) {
    diagnostics.circularReferences.push({
      themeId,
      token: tokenName,
      reference: value,
      cycle: [...chain, refName]
    });
    return value;
  }

  const referenced = lookup.get(refName);
  if (!referenced) {
    diagnostics.unresolvedReferences.push({
      themeId,
      token: tokenName,
      reference: value,
      reason: "missing"
    });
    return value;
  }

  return resolveAnyValue(
    tokenValue(referenced),
    lookup,
    diagnostics,
    themeId,
    tokenName,
    [...stack, refName],
    [...chain, refName]
  );
}

function buildResolvedTokens(rawJson, themeId, diagnostics) {
  const flat = flattenTokens(rawJson);
  const lookup = buildTokenLookup(flat);

  return flat.map((token) => {
    const rawValue = tokenValue(token);
    let resolvedValue = resolveAnyValue(
      rawValue,
      lookup,
      diagnostics,
      themeId,
      token.name
    );

    if (isColorToken(token)) {
      const unresolvedReference = extractReferenceName(resolvedValue);
      if (unresolvedReference) {
        diagnostics.emittedFallbackColors.push({
          themeId,
          token: token.name,
          value: resolvedValue,
          fallback: SAFE_FALLBACK_COLOR,
          reason: "unresolved-color-reference"
        });
        resolvedValue = SAFE_FALLBACK_COLOR;
      } else if (!parseColorToRgba(resolvedValue)) {
        diagnostics.invalidColors.push({
          themeId,
          token: token.name,
          value: resolvedValue,
          fallback: SAFE_FALLBACK_COLOR
        });
        diagnostics.emittedFallbackColors.push({
          themeId,
          token: token.name,
          value: resolvedValue,
          fallback: SAFE_FALLBACK_COLOR,
          reason: "invalid-color"
        });
        resolvedValue = SAFE_FALLBACK_COLOR;
      }
    }

    return {
      ...token,
      value: resolvedValue,
      resolvedValue,
      resolvedType: tokenType(token),
      normalizedName: normalizeTokenName(token)
    };
  });
}

function extractColorMap(tokens) {
  return Object.fromEntries(
    tokens
      .filter(isColorToken)
      .map((token) => {
        const normalized = normalizeTokenName(token);
        const value = colorToCssHex(token.resolvedValue ?? token.value);
        return [normalized, value];
      })
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function buildRoleColors(roles, colors, themeId, diagnostics) {
  const roleColors = {};

  for (const role of Object.keys(ROLE_CANDIDATES)) {
    const tokenName = roles[role];
    const value = tokenName ? colors[tokenName] : null;
    if (value) {
      roleColors[role] = value;
      continue;
    }

    const fallback = role.startsWith("on") ? "#FFFFFF" : SAFE_FALLBACK_COLOR;
    roleColors[role] = fallback;
    diagnostics.emittedFallbackColors.push({
      themeId,
      role,
      value: null,
      fallback,
      reason: "no-resolved-role-color"
    });
  }

  return roleColors;
}

function extractDimensionMap(tokens) {
  return Object.fromEntries(
    tokens
      .filter(isDimensionToken)
      .map((token) => [normalizeTokenName(token), token.resolvedValue ?? token.value])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function extractTypographyMap(tokens) {
  return Object.fromEntries(
    tokens
      .filter(isTypographyToken)
      .map((token) => [normalizeTokenName(token), token.resolvedValue ?? token.value])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function extractTokenMap(tokens) {
  return Object.fromEntries(
    tokens
      .map((token) => [normalizeTokenName(token), token.resolvedValue ?? token.value])
      .sort(([a], [b]) => a.localeCompare(b))
  );
}

function extractCssVariableMap(tokenMap) {
  return Object.fromEntries(
    Object.entries(tokenMap).map(([key, value]) => [`--${toKebabCase(key)}`, value])
  );
}

function inferThemeId({ label, mode, contrast }) {
  return `${label}-${mode}-${contrast}`.toLowerCase().replace(/[^a-z0-9-]+/g, "-");
}

export function buildThemeModel({
  filePath,
  label,
  mode,
  contrast,
  rawJson
}) {
  const id = inferThemeId({ label, mode, contrast });
  const diagnostics = createDiagnostics();
  const tokens = buildResolvedTokens(rawJson, id, diagnostics);

  const tokenMap = extractTokenMap(tokens);
  const colors = extractColorMap(tokens);
  const dimensions = extractDimensionMap(tokens);
  const typography = extractTypographyMap(tokens);
  const { safeDefault, roles } = buildRoleMap(tokens, id, diagnostics);
  const roleColors = buildRoleColors(roles, colors, id, diagnostics);

  return {
    id,
    label,
    mode,
    contrast,
    sourceFile: filePath,
    sourceName: path.basename(filePath),
    tokens,
    tokenMap,
    colors,
    dimensions,
    typography,
    roles,
    roleColors,
    safeDefaultColorName: safeDefault,
    cssVariables: extractCssVariableMap(tokenMap),
    diagnostics: sortDiagnostics(diagnostics)
  };
}

export function buildThemeBundle(themeModels) {
  const themes = [...themeModels];
  const byId = Object.fromEntries(themes.map((theme) => [theme.id, theme]));

  const get = (mode, contrast) =>
    themes.find((theme) => theme.mode === mode && theme.contrast === contrast) ?? null;

  const defaultLight = get("light", "default");
  const defaultDark = get("dark", "default");
  const mediumLight = get("light", "medium");
  const mediumDark = get("dark", "medium");
  const highLight = get("light", "high");
  const highDark = get("dark", "high");

  if (!defaultLight) {
    throw new Error("Missing default light theme model.");
  }

  if (!defaultDark) {
    throw new Error("Missing default dark theme model.");
  }

  return {
    themes,
    byId,
    defaultThemeId: defaultLight.id,
    defaultLight,
    defaultDark,
    mediumLight,
    mediumDark,
    highLight,
    highDark
  };
}

