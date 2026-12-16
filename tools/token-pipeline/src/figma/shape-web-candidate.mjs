import { parseCssDeclarations } from "../emitters/web-candidate.mjs";

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function checkedDeclarations(css) {
  if (typeof css !== "string") {
    throw new Error("Shape CSS for comparison must be a string.");
  }
  return parseCssDeclarations(css, { rejectDuplicates: true });
}

function pixelNumber(value) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?px$/i.test(value)) return null;
  const number = Number(value.slice(0, -2));
  return Number.isFinite(number) ? number : null;
}

export function compareShapeCss(candidateCss, productionCss) {
  const candidate = checkedDeclarations(candidateCss);
  const production = checkedDeclarations(productionCss);
  const sharedNames = [...candidate.keys()].filter((name) => production.has(name)).sort(compareText);
  const matchingNames = [];
  const numericFormatDifferingNames = [];
  const differingNames = [];

  for (const name of sharedNames) {
    const candidateValue = candidate.get(name);
    const productionValue = production.get(name);
    if (candidateValue === productionValue) {
      matchingNames.push(name);
    } else if (
      pixelNumber(candidateValue) !== null &&
      pixelNumber(candidateValue) === pixelNumber(productionValue)
    ) {
      numericFormatDifferingNames.push(name);
    } else {
      differingNames.push(name);
    }
  }

  return {
    candidateDeclarations: candidate.size,
    productionDeclarations: production.size,
    sharedNames,
    matchingNames,
    numericFormatDifferingNames,
    differingNames,
    candidateOnlyNames: [...candidate.keys()].filter((name) => !production.has(name)).sort(compareText),
    productionOnlyNames: [...production.keys()].filter((name) => !candidate.has(name)).sort(compareText)
  };
}

export function renderShapeWebCandidate(model, productionCss) {
  if (!Array.isArray(model?.corners) || model.corners.length === 0) {
    throw new Error("Web shape model must contain corners.");
  }
  const declarations = model.corners.map((corner) => {
    if (typeof corner?.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(corner.id)) {
      throw new Error("Invalid Web shape identifier.");
    }
    if (
      corner.resolvedType !== "FLOAT" ||
      typeof corner.value !== "number" ||
      !Number.isFinite(corner.value) ||
      corner.value < 0
    ) {
      throw new Error(`Invalid Web shape value for ${corner.id}.`);
    }
    return { name: `--shape-corner-${corner.id}`, value: `${corner.value}px` };
  });
  declarations.sort((left, right) => compareText(left.name, right.name));
  for (let index = 1; index < declarations.length; index += 1) {
    if (declarations[index - 1].name === declarations[index].name) {
      throw new Error(`Duplicate Web shape declaration: ${declarations[index].name}.`);
    }
  }
  const body = declarations.map(({ name, value }) => `  ${name}: ${value};`).join("\n");
  const css = `:root {\n${body}\n}\n`;
  return {
    file: "pulse-shape-candidate.css",
    css,
    declarations,
    report: { comparison: compareShapeCss(css, productionCss) }
  };
}
