import {
  toKebabCase
} from "../core/token-core.mjs";

function compareNames(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

export function renderCandidateCss(theme) {
  const declarations = Object.entries(theme.tokenMap)
    .map(([name, value]) => [
      `--${toKebabCase(name)}`,
      typeof value === "number" ? `${value}px` : String(value)
    ])
    .sort(([left], [right]) => compareNames(left, right));

  const seen = new Set();
  for (const [name] of declarations) {
    if (seen.has(name)) {
      throw new Error(`Duplicate normalized CSS token name: ${name}`);
    }
    seen.add(name);
  }

  const selector =
    theme.mode === "light" && theme.contrast === "default"
      ? `:root,\n[data-ascom-theme="${theme.id}"]`
      : `[data-ascom-theme="${theme.id}"]`;
  const body = declarations
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");

  return `${selector} {\n${body}\n}\n`;
}

export function parseCssDeclarations(css) {
  const source = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const declarations = new Map();

  for (const match of source.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) {
    declarations.set(
      match[1],
      match[2].trim().replace(/\s+/g, " ")
    );
  }

  return declarations;
}

function normalizeCssValue(value) {
  return value.trim().replace(/\s+/g, " ").toLowerCase();
}

export function compareCssDeclarations(candidateCss, currentCss) {
  const candidate = parseCssDeclarations(candidateCss);
  const current = parseCssDeclarations(currentCss);
  const sharedNames = [...candidate.keys()]
    .filter((name) => current.has(name))
    .sort(compareNames);
  const matchingNames = sharedNames.filter(
    (name) =>
      normalizeCssValue(candidate.get(name)) ===
      normalizeCssValue(current.get(name))
  );
  const differingNames = sharedNames.filter(
    (name) => !matchingNames.includes(name)
  );
  const historicalOnlyNames = [...candidate.keys()]
    .filter((name) => !current.has(name))
    .sort(compareNames);
  const currentOnlyNames = [...current.keys()]
    .filter((name) => !candidate.has(name))
    .sort(compareNames);

  return {
    candidateDeclarations: candidate.size,
    currentDeclarations: current.size,
    sharedNames: sharedNames.length,
    matchingValues: matchingNames.length,
    differingValues: differingNames.length,
    historicalOnlyNames: historicalOnlyNames.length,
    currentOnlyNames: currentOnlyNames.length,
    differingExamples: differingNames.slice(0, 15).map((name) => ({
      name,
      historical: candidate.get(name),
      current: current.get(name)
    })),
    historicalOnlyExamples: historicalOnlyNames.slice(0, 15),
    currentOnlyExamples: currentOnlyNames.slice(0, 15)
  };
}
