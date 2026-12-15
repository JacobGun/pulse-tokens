import { parseCssDeclarations } from "../emitters/web-candidate.mjs";

const WEIGHTS = new Map([
  ["Regular", 400],
  ["Medium", 500],
  ["SemiBold", 600]
]);

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function propertyValue(properties, key, type) {
  const property = properties?.[key];
  if (!property || property.resolvedType !== type) {
    throw new Error(`Missing or invalid Web typography property ${key}.`);
  }
  return property.value;
}

function weightValue(value) {
  if (!WEIGHTS.has(value)) {
    throw new Error("Unsupported Web typography weight.");
  }
  return String(WEIGHTS.get(value));
}

function pixelValue(value, property) {
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (property !== "tracking" && value < 0)
  ) {
    throw new Error(`Invalid Web typography ${property} value.`);
  }
  return `${value}px`;
}

function checkedDeclarations(css) {
  if (typeof css !== "string") {
    throw new Error("Typography CSS for comparison must be a string.");
  }
  return parseCssDeclarations(css, { rejectDuplicates: true });
}

function pixelNumber(value) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?px$/i.test(value)) return null;
  const number = Number(value.slice(0, -2));
  return Number.isFinite(number) ? number : null;
}

export function compareTypographyCss(candidateCss, productionCss) {
  const candidate = checkedDeclarations(candidateCss);
  const production = checkedDeclarations(productionCss);
  const sharedNames = [...candidate.keys()].filter((name) => production.has(name)).sort(compareText);
  const matchingNames = [];
  const weightFormatDifferingNames = [];
  const numericFormatDifferingNames = [];
  const differingNames = [];

  for (const name of sharedNames) {
    const candidateValue = candidate.get(name);
    const productionValue = production.get(name);
    if (candidateValue === productionValue) {
      matchingNames.push(name);
    } else if (
      /-weight(?:-emphasized)?$/.test(name) &&
      WEIGHTS.has(productionValue) &&
      candidateValue === String(WEIGHTS.get(productionValue))
    ) {
      weightFormatDifferingNames.push(name);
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
    weightFormatDifferingNames,
    numericFormatDifferingNames,
    differingNames,
    candidateOnlyNames: [...candidate.keys()].filter((name) => !production.has(name)).sort(compareText),
    productionOnlyNames: [...production.keys()].filter((name) => !candidate.has(name)).sort(compareText)
  };
}

export function renderTypographyWebCandidate(model, productionCss) {
  if (!Array.isArray(model?.roles) || model.roles.length === 0) {
    throw new Error("Web typography model must contain roles.");
  }
  const declarations = [];
  for (const role of model.roles) {
    if (typeof role.id !== "string" || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(role.id)) {
      throw new Error("Invalid Web typography role identifier.");
    }
    const properties = role.properties;
    const font = propertyValue(properties, "font", "STRING");
    if (font !== "Inter") {
      throw new Error("Unsupported Web typography font; expected Inter.");
    }
    const prefix = `--type-${role.id}`;
    declarations.push(
      { name: `${prefix}-font`, value: '"Inter"' },
      { name: `${prefix}-weight`, value: weightValue(propertyValue(properties, "weight", "STRING")) },
      { name: `${prefix}-size`, value: pixelValue(propertyValue(properties, "size", "FLOAT"), "size") },
      { name: `${prefix}-tracking`, value: pixelValue(propertyValue(properties, "tracking", "FLOAT"), "tracking") },
      { name: `${prefix}-line-height`, value: pixelValue(propertyValue(properties, "lineHeight", "FLOAT"), "line height") }
    );
    if (Object.hasOwn(properties, "weightEmphasized")) {
      declarations.push({
        name: `${prefix}-weight-emphasized`,
        value: weightValue(propertyValue(properties, "weightEmphasized", "STRING"))
      });
    }
  }
  declarations.sort((left, right) => compareText(left.name, right.name));
  for (let index = 1; index < declarations.length; index += 1) {
    if (declarations[index - 1].name === declarations[index].name) {
      throw new Error(`Duplicate Web typography declaration: ${declarations[index].name}.`);
    }
  }
  const body = declarations.map(({ name, value }) => `  ${name}: ${value};`).join("\n");
  const css = `:root {\n${body}\n}\n`;
  return {
    file: "pulse-typography-candidate.css",
    css,
    declarations,
    report: { comparison: compareTypographyCss(css, productionCss) }
  };
}
