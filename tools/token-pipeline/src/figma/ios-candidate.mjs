import { toCamelCase } from "../core/token-core.mjs";
import { validateExport } from "../../../figma-variable-exporter/validate-export.mjs";
import { normalizeLocalVariablesResponse } from "./normalizer.mjs";
import { buildPulseColorModel, checkedColor } from "./color-model.mjs";

const THEMES = Object.freeze([
  { mode: "light", contrast: "default", identifier: "light" },
  { mode: "light", contrast: "medium", identifier: "lightMediumContrast" },
  { mode: "light", contrast: "high", identifier: "lightHighContrast" },
  { mode: "dark", contrast: "default", identifier: "dark" },
  { mode: "dark", contrast: "medium", identifier: "darkMediumContrast" },
  { mode: "dark", contrast: "high", identifier: "darkHighContrast" }
]);

const RESERVED_IDENTIFIERS = new Set([
  "associatedtype", "class", "deinit", "enum", "extension", "fileprivate",
  "func", "import", "init", "inout", "internal", "let", "open", "operator",
  "private", "protocol", "public", "rethrows", "static", "struct", "subscript",
  "typealias", "var", "break", "case", "continue", "default", "defer", "do",
  "else", "fallthrough", "for", "guard", "if", "in", "repeat", "return",
  "switch", "where", "while", "as", "any", "catch", "false", "is", "nil",
  "self", "super", "throw", "throws", "true", "try", "actor", "async",
  "await", "borrow", "borrowing", "consume", "consuming", "discard",
  "distributed", "each", "isolated", "macro", "nonisolated", "package",
  "precedencegroup", "sending", "some", "associativity", "convenience",
  "didset", "dynamic", "final", "get", "higherthan", "indirect", "infix",
  "lazy", "left", "lowerthan", "mutating", "none", "nonmutating", "optional",
  "override", "postfix", "precedence", "prefix", "required", "right", "set",
  "type", "unowned", "weak", "willset", "allcases"
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function swiftIdentifier(name) {
  const parts = name.split(/[^a-zA-Z0-9]+/).filter(Boolean);
  if (parts.length === 0 || !/^[a-zA-Z]/.test(parts[0])) {
    throw new Error(`Invalid Swift identifier for ${JSON.stringify(name)}.`);
  }
  const identifier = toCamelCase(name);
  if (!/^[a-zA-Z][a-zA-Z0-9]*$/.test(identifier) || RESERVED_IDENTIFIERS.has(identifier.toLowerCase())) {
    throw new Error(`Invalid or reserved Swift identifier ${identifier}.`);
  }
  return identifier;
}

function swiftColor(color) {
  const { r, g, b, a } = checkedColor(color, ["literal"]);
  return `PulseRGBA(red: ${JSON.stringify(r)}, green: ${JSON.stringify(g)}, blue: ${JSON.stringify(b)}, alpha: ${JSON.stringify(a)})`;
}

function renderSwift(entries, themes) {
  const tokenCases = entries.map(({ identifier }) => `  case ${identifier}`).join("\n");
  const themeCases = THEMES.map(({ identifier }) => `  case ${identifier}`).join("\n");
  const tokenSwitch = entries.map(({ identifier, variableId }) => {
    const cases = themes.map(({ definition, colorsById }) => {
      const token = colorsById.get(variableId);
      if (!token) throw new Error(`Missing color ${variableId} in ${definition.identifier}.`);
      return `      case .${definition.identifier}: return ${swiftColor(token.color)}`;
    }).join("\n");
    return `    case .${identifier}:\n      switch theme {\n${cases}\n      }`;
  }).join("\n");

  return `#if canImport(SwiftUI)
import SwiftUI
#endif
#if canImport(UIKit)
import UIKit
#endif

public enum PulseColorTheme: CaseIterable {
${themeCases}
}

public enum PulseColorToken: CaseIterable {
${tokenCases}
}

public struct PulseRGBA {
  public let red: Double
  public let green: Double
  public let blue: Double
  public let alpha: Double
}

#if canImport(SwiftUI)
extension PulseRGBA {
  public var swiftUIColor: SwiftUI.Color {
    SwiftUI.Color(.sRGB, red: red, green: green, blue: blue, opacity: alpha)
  }
}
#endif

#if canImport(UIKit)
extension PulseRGBA {
  public var uiColor: UIKit.UIColor {
    UIKit.UIColor(red: CGFloat(red), green: CGFloat(green), blue: CGFloat(blue), alpha: CGFloat(alpha))
  }
}
#endif

public enum PulseColors {
  public static func color(_ token: PulseColorToken, theme: PulseColorTheme) -> PulseRGBA {
    switch token {
${tokenSwitch}
    }
  }
}
`;
}

export function buildIosCandidates(response, {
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
  return renderIosCandidates(model, validation);
}

export function renderIosCandidates(model, validation) {
  const themes = THEMES.map((definition) => {
    const theme = model.themes.find((candidate) =>
      candidate.mode === definition.mode && candidate.contrast === definition.contrast
    );
    if (!theme) throw new Error(`Missing iOS candidate theme ${definition.identifier}.`);
    return { definition, theme, colorsById: new Map(theme.colors.map((color) => [color.variableId, color])) };
  });
  const used = new Set();
  const entries = [];
  function addEntry(name, variableId, role = null) {
    const identifier = swiftIdentifier(name);
    const collisionKey = identifier.toLowerCase();
    if (used.has(collisionKey)) throw new Error(`Duplicate Swift identifier ${identifier}.`);
    used.add(collisionKey);
    entries.push({ identifier, variableId, role });
  }
  const firstTheme = themes[0].theme;
  for (const token of firstTheme.colors) addEntry(token.name, token.variableId);
  for (const [role, variableId] of Object.entries(firstTheme.roles)) addEntry(role, variableId, role);
  entries.sort((left, right) => compareText(left.identifier, right.identifier));
  const swift = renderSwift(entries, themes);
  const modes = themes.map(({ definition, theme, colorsById }) => ({
    themeId: theme.id,
    swiftTheme: definition.identifier,
    mode: theme.mode,
    contrast: theme.contrast,
    modeId: theme.modeId,
    collectionModeSelections: theme.collectionModeSelections,
    colors: entries.map(({ identifier, variableId, role }) => {
      const token = colorsById.get(variableId);
      if (!token) throw new Error(`Missing color ${variableId} in ${definition.identifier}.`);
      return {
        swiftIdentifier: identifier,
        role,
        variableId,
        collectionId: token.collectionId,
        sourceName: token.name,
        selectedModeId: theme.modeId,
        aliasChain: token.aliasChain,
        provenance: token.provenance,
        resolvedColor: token.color
      };
    })
  }));
  return {
    files: [{ file: "PulseColors.generated.swift", swift }],
    report: { validation, modes }
  };
}
