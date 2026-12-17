import { toCamelCase } from "../core/token-core.mjs";

const RESERVED_IDENTIFIERS = new Set([
  "associatedtype", "class", "deinit", "enum", "extension", "fileprivate",
  "func", "import", "init", "inout", "internal", "let", "open", "operator",
  "private", "protocol", "public", "rethrows", "static", "struct", "subscript",
  "typealias", "var", "break", "case", "continue", "default", "defer", "do",
  "else", "fallthrough", "for", "guard", "if", "in", "repeat", "return",
  "switch", "where", "while", "as", "any", "catch", "false", "is", "nil",
  "self", "super", "throw", "throws", "true", "try"
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function swiftNumber(value) {
  const text = String(value);
  // Avoid integer-literal overflow by emitting large integers as floating-point literals.
  return Number.isInteger(value) && value > 2147483647 && !text.includes("e") ? `${text}.0` : text;
}

export function renderShapeIosCandidate(model) {
  if (!Array.isArray(model?.corners) || model.corners.length === 0) {
    throw new Error("iOS shape model must contain corners.");
  }
  if (
    !model.source || typeof model.source !== "object" || Array.isArray(model.source) ||
    typeof model.collectionId !== "string" || !model.collectionId ||
    typeof model.modeId !== "string" || !model.modeId ||
    !model.collectionModeSelections || typeof model.collectionModeSelections !== "object" ||
    Array.isArray(model.collectionModeSelections)
  ) {
    throw new Error("Invalid iOS shape source provenance.");
  }
  const names = new Set();
  const corners = model.corners.map((corner) => {
    if (typeof corner?.id !== "string" || !/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(corner.id)) {
      throw new Error("Invalid iOS shape identifier.");
    }
    const swiftIdentifier = toCamelCase(corner.id);
    if (RESERVED_IDENTIFIERS.has(swiftIdentifier.toLowerCase())) {
      throw new Error(`Reserved iOS shape identifier ${swiftIdentifier}.`);
    }
    const key = swiftIdentifier.toLowerCase();
    if (names.has(key)) throw new Error(`Duplicate iOS shape identifier ${swiftIdentifier}.`);
    names.add(key);
    if (
      corner.resolvedType !== "FLOAT" ||
      typeof corner.value !== "number" ||
      !Number.isFinite(corner.value) ||
      corner.value < 0
    ) {
      throw new Error(`Invalid iOS shape value for ${corner.id}.`);
    }
    if (
      typeof corner.variableId !== "string" || !corner.variableId ||
      typeof corner.name !== "string" || !corner.name ||
      !Array.isArray(corner.aliasChain) || corner.aliasChain.length === 0 ||
      corner.aliasChain[0] !== corner.variableId ||
      !Array.isArray(corner.provenance) || corner.provenance.length !== corner.aliasChain.length ||
      corner.provenance.some((entry, index) =>
        typeof corner.aliasChain[index] !== "string" || !corner.aliasChain[index] ||
        !entry || entry.variableId !== corner.aliasChain[index] ||
        typeof entry.collectionId !== "string" || !entry.collectionId ||
        typeof entry.name !== "string" || !entry.name ||
        entry.resolvedType !== "FLOAT" || typeof entry.modeId !== "string" || !entry.modeId
      )
    ) {
      throw new Error(`Invalid iOS shape provenance for ${corner.id}.`);
    }
    return {
      swiftIdentifier,
      id: corner.id,
      variableId: corner.variableId,
      sourceName: corner.name,
      resolvedType: corner.resolvedType,
      value: corner.value,
      aliasChain: [...corner.aliasChain],
      provenance: corner.provenance.map((entry) => ({ ...entry }))
    };
  }).sort((left, right) => compareText(left.swiftIdentifier, right.swiftIdentifier));
  const declarations = corners.map(({ swiftIdentifier, value }) =>
    `  public static let ${swiftIdentifier}: CGFloat = ${swiftNumber(value)}`
  ).join("\n");
  return {
    file: "PulseCornerRadius.generated.swift",
    swift: `import CoreGraphics\n\npublic enum PulseCornerRadius {\n${declarations}\n}\n`,
    report: {
      source: { ...model.source },
      collectionId: model.collectionId,
      modeId: model.modeId,
      collectionModeSelections: Object.fromEntries(
        Object.entries(model.collectionModeSelections).sort(([left], [right]) => compareText(left, right))
      ),
      corners
    }
  };
}
