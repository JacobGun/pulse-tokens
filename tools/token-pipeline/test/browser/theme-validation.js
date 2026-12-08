import { parseStylesheet } from "../helpers/production-css-parser.mjs";

const modes = [
  { slug: "light", primary: "#196967", onPrimary: "#ffffff", surface: "#fdfcfc", onSurface: "#1a1c1c" },
  { slug: "light-high-contrast", primary: "#003231", onPrimary: "#ffffff", surface: "#f8f9fa", onSurface: "#000000" },
  { slug: "light-medium-contrast", primary: "#003d3c", onPrimary: "#ffffff", surface: "#f8f9fa", onSurface: "#0f1212" },
  { slug: "dark", primary: "#8cd3d1", onPrimary: "#003736", surface: "#131414", onSurface: "#e3e2e2" },
  { slug: "dark-high-contrast", primary: "#b5fdfa", onPrimary: "#000000", surface: "#111414", onSurface: "#ffffff" },
  { slug: "dark-medium-contrast", primary: "#a1e9e7", onPrimary: "#002b2a", surface: "#111414", onSurface: "#ffffff" }
];

const root = document.documentElement;
const summary = document.getElementById("summary");
const results = document.getElementById("results");
const select = document.getElementById("theme");
let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function equal(actual, expected, message) {
  assert(actual === expected, `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function record(name, error) {
  const item = document.createElement("li");
  item.className = error ? "fail" : "pass";
  item.textContent = error ? `FAIL: ${name}: ${error.message}` : `PASS: ${name}`;
  results.append(item);
  if (error) failed += 1;
  else passed += 1;
}

function check(name, run) {
  try {
    run();
    record(name);
  } catch (error) {
    record(name, error);
  }
}

function value(element, name) {
  return getComputedStyle(element).getPropertyValue(name).trim();
}

function loadStylesheet(url) {
  return new Promise((resolve, reject) => {
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url.href;
    const timeout = setTimeout(() => {
      link.remove();
      reject(new Error(`Timed out loading ${url.pathname}`));
    }, 10000);
    link.onload = () => {
      clearTimeout(timeout);
      resolve(link);
    };
    link.onerror = () => {
      clearTimeout(timeout);
      link.remove();
      reject(new Error(`Cannot load stylesheet ${url.pathname}`));
    };
    document.head.append(link);
  });
}

function declaredNames(sheet, names = new Set()) {
  assert(sheet, "Missing imported production stylesheet");
  for (const rule of sheet.cssRules) {
    if (rule.type === CSSRule.IMPORT_RULE) {
      declaredNames(rule.styleSheet, names);
    } else {
      assert(rule.type === CSSRule.STYLE_RULE, "Unexpected production CSS rule");
      for (const name of rule.style) {
        assert(name.startsWith("--"), `Unexpected production property ${name}`);
        assert(!names.has(name), `Duplicate production property ${name}`);
        names.add(name);
      }
    }
  }
  return names;
}

async function baselineContract() {
  const response = await fetch(new URL("../fixtures/production-css-contract.json", import.meta.url));
  assert(response.ok, `Cannot load production snapshot: HTTP ${response.status}`);
  const snapshot = await response.json();
  const seen = new Map();
  const lightRules = parseStylesheet(
    snapshot.stylesheets["./src/pulse-light.css"].join("\n"), "Light snapshot", seen
  );
  const mappingRules = parseStylesheet(
    snapshot.stylesheets["./src/mappings/pulse-m3-mapping.css"].join("\n"), "M3 snapshot", seen
  );
  const light = new Map(lightRules.flatMap((rule) =>
    rule.declarations.map(({ name, value: literal }) => [name, literal])
  ));
  const mapping = mappingRules.flatMap((rule) => rule.declarations);
  equal(light.size, 327, "Light snapshot count");
  equal(mapping.length, 46, "M3 snapshot count");
  const expected = new Map(light);
  for (const declaration of mapping) {
    const match = /^var\((--[a-zA-Z0-9_-]+)\)$/.exec(declaration.value);
    assert(match, `Unsupported snapshot mapping ${declaration.name}`);
    const target = match[1];
    if (target === "--schemes-Secondary") {
      equal(declaration.name, "--m3e-nav-item-active-label-text-color", "Known defect mapping");
      assert(!light.has(target), "The known case-sensitive defect has changed");
      expected.set(declaration.name, "");
    } else {
      assert(light.has(target), `Missing snapshot mapping target ${target}`);
      expected.set(declaration.name, light.get(target));
    }
  }
  equal(expected.size, 373, "Public snapshot count");
  return { expected, light };
}

function assertBaseline(expected) {
  for (const [name, expectedValue] of expected) {
    equal(value(root, name), expectedValue, name);
  }
}

function computedColor(element, name) {
  const token = value(element, name);
  assert(token && CSS.supports("color", token), `${name} is missing or not a valid color: ${token}`);
  const probe = document.createElement("span");
  probe.style.color = `var(${name})`;
  element.append(probe);
  const color = getComputedStyle(probe).color;
  probe.remove();
  return color;
}

function assertColor(element, name, expected) {
  equal(value(element, name), expected, name);
  const probe = document.createElement("span");
  probe.style.color = expected;
  element.append(probe);
  const reference = getComputedStyle(probe).color;
  probe.remove();
  equal(computedColor(element, name), reference, `${name} computed color`);
}

function contrast(first, second) {
  function luminance(color) {
    const match = /^rgb\(\s*(\d+),\s*(\d+),\s*(\d+)\s*\)$/.exec(color);
    assert(match, `Expected an opaque computed RGB color, got ${color}`);
    const channels = match.slice(1).map((channel) => {
      const number = Number(channel) / 255;
      return number <= 0.04045 ? number / 12.92 : ((number + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
  }
  const values = [luminance(first), luminance(second)].sort((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}

function scopedElements() {
  const outer = document.createElement("div");
  const inner = document.createElement("div");
  const sibling = document.createElement("div");
  const inherited = document.createElement("div");
  outer.dataset.pulseFigmaMode = "dark";
  inner.dataset.pulseFigmaMode = "light";
  sibling.dataset.pulseFigmaMode = "dark-high-contrast";
  outer.append(inner, sibling, inherited);
  document.body.append(outer);
  return { outer, inner, sibling, inherited };
}

async function main() {
  const productionUrl = new URL("../../../../packages/tokens/index.css", import.meta.url);
  const production = await loadStylesheet(productionUrl);
  const { expected, light } = await baselineContract();

  check("Production CSS declares exactly the 373 snapshot properties", () => {
    const names = declaredNames(production.sheet);
    equal(names.size, 373, "Declared property count");
    for (const name of expected.keys()) assert(names.has(name), `Missing declaration ${name}`);
  });
  check("All 373 default Light computed properties match the snapshot before candidates", () => {
    assertBaseline(expected);
    equal(value(root, "--neutral-85"), "#d5d4d4", "Legacy neutral");
  });
  const before = new Map([...expected.keys()].map((name) => [name, value(root, name)]));

  const candidateResults = await Promise.allSettled(modes.map((mode) =>
    loadStylesheet(new URL(`../../.generated/figma/web/pulse-${mode.slug}-candidate.css`, import.meta.url))
  ));
  for (let index = 0; index < candidateResults.length; index += 1) {
    const outcome = candidateResults[index];
    record(`Load ${modes[index].slug} candidate`, outcome.status === "rejected" ? outcome.reason : null);
  }
  assert(candidateResults.every((outcome) => outcome.status === "fulfilled"),
    "Candidate CSS is missing or inaccessible; remaining candidate checks cannot run.");

  check("All 373 default Light properties remain unchanged after candidate loading", () => {
    assertBaseline(expected);
    for (const [name, original] of before) equal(value(root, name), original, name);
    equal(value(root, "--neutral-85"), "#d5d4d4", "Legacy neutral");
    equal(value(root, "--category-colors-black"), "", "Candidate color outside an opted-in scope");
  });
  check("Light candidate preserves all 326 shared production colors", () => {
    root.dataset.pulseFigmaMode = "light";
    try {
      let count = 0;
      for (const [name, literal] of light) {
        if (name === "--neutral-85") continue;
        equal(value(root, name), literal, name);
        count += 1;
      }
      equal(count, 326, "Shared Light color count");
      equal(value(root, "--neutral-85"), "#d5d4d4", "Legacy neutral");
    } finally {
      delete root.dataset.pulseFigmaMode;
    }
  });

  for (const mode of modes) {
    check(`${mode.slug}: root colors and representative text contrast`, () => {
      root.dataset.pulseFigmaMode = mode.slug;
      try {
        for (const [name, expectedColor] of [
          ["--schemes-primary", mode.primary],
          ["--schemes-on-primary", mode.onPrimary],
          ["--schemes-surface", mode.surface],
          ["--schemes-on-surface", mode.onSurface]
        ]) assertColor(root, name, expectedColor);
        for (const [foreground, background] of [
          ["--schemes-on-primary", "--schemes-primary"],
          ["--schemes-on-surface", "--schemes-surface"]
        ]) {
          const ratio = contrast(computedColor(root, foreground), computedColor(root, background));
          assert(ratio >= 4.5, `${foreground} on ${background}: contrast ${ratio.toFixed(2)} is below 4.5:1`);
        }
      } finally {
        delete root.dataset.pulseFigmaMode;
      }
    });
  }

  check("Nested and sibling themes are isolated; unthemed children inherit", () => {
    const { outer, inner, sibling, inherited } = scopedElements();
    try {
      assertColor(outer, "--schemes-primary", "#8cd3d1");
      assertColor(inner, "--schemes-primary", "#196967");
      assertColor(sibling, "--schemes-primary", "#b5fdfa");
      assertColor(inherited, "--schemes-primary", "#8cd3d1");
      assertColor(root, "--schemes-primary", "#196967");
      equal(value(inner, "--neutral-85"), "#d5d4d4", "Inherited legacy neutral");
    } finally {
      outer.remove();
    }
  });
  check("Consumer overrides win locally without leaking into siblings", () => {
    const { outer, inner, sibling, inherited } = scopedElements();
    try {
      outer.style.setProperty("--schemes-primary", "#123456");
      assertColor(outer, "--schemes-primary", "#123456");
      assertColor(inherited, "--schemes-primary", "#123456");
      assertColor(inner, "--schemes-primary", "#196967");
      inner.style.setProperty("--schemes-primary", "#654321");
      assertColor(inner, "--schemes-primary", "#654321");
      assertColor(sibling, "--schemes-primary", "#b5fdfa");
      assertColor(root, "--schemes-primary", "#196967");
    } finally {
      outer.remove();
    }
  });
  check("Unknown modes inherit their parent; an unknown root keeps production Light", () => {
    const { outer, inherited } = scopedElements();
    try {
      inherited.dataset.pulseFigmaMode = "not-a-mode";
      assertColor(inherited, "--schemes-primary", "#8cd3d1");
      root.dataset.pulseFigmaMode = "not-a-mode";
      assertColor(root, "--schemes-primary", "#196967");
    } finally {
      delete root.dataset.pulseFigmaMode;
      outer.remove();
    }
  });
  check("Root M3 mappings follow a root candidate theme", () => {
    root.dataset.pulseFigmaMode = "dark";
    try {
      equal(value(root, "--md-sys-color-primary"), "#8cd3d1", "Root M3 primary");
    } finally {
      delete root.dataset.pulseFigmaMode;
    }
  });
  check("Root-only M3 mappings are inherited stale by nested themes", () => {
    const { outer } = scopedElements();
    try {
      equal(value(outer, "--schemes-primary"), "#8cd3d1", "Nested primary");
      equal(value(outer, "--md-sys-color-primary"), "#196967", "Inherited root M3 primary");
      outer.style.setProperty("--md-sys-color-primary", "var(--schemes-primary)");
      equal(value(outer, "--md-sys-color-primary"), "#8cd3d1", "Test-only scoped M3 redeclaration");
    } finally {
      outer.remove();
    }
  });
  check("Navigation mappings need their existing ascom selector for nested themes", () => {
    const { outer } = scopedElements();
    try {
      const name = "--m3e-nav-item-inactive-label-text-color";
      const rootMapping = value(root, name);
      equal(value(outer, name), rootMapping, "Without ascom selector");
      const nestedColor = value(outer, "--schemes-on-surface-variant");
      assert(nestedColor && nestedColor !== rootMapping, "Expected distinct nested navigation color");
      outer.dataset.ascomTheme = "pulse-dark-default";
      equal(value(outer, name), nestedColor, "With ascom selector");
    } finally {
      outer.remove();
    }
  });
  check("Known case-sensitive M3 reference remains unresolved", () => {
    const { outer } = scopedElements();
    try {
      outer.dataset.ascomTheme = "pulse-dark-default";
      assert(value(root, "--schemes-secondary"), "Missing lowercase root secondary");
      assert(value(outer, "--schemes-secondary"), "Missing lowercase nested secondary");
      equal(value(root, "--schemes-Secondary"), "", "Uppercase root secondary");
      equal(value(outer, "--schemes-Secondary"), "", "Uppercase nested secondary");
      equal(value(root, "--m3e-nav-item-active-label-text-color"), "", "Root defective mapping");
      equal(value(outer, "--m3e-nav-item-active-label-text-color"), "", "Nested defective mapping");
    } finally {
      outer.remove();
    }
  });
  select.disabled = false;
  select.addEventListener("change", () => {
    if (select.value) root.dataset.pulseFigmaMode = select.value;
    else delete root.dataset.pulseFigmaMode;
  });
}

try {
  await main();
} catch (error) {
  record("Validation could not complete", error);
}
summary.dataset.status = failed ? "fail" : "pass";
summary.className = failed ? "fail" : "pass";
summary.textContent = `${passed} passed, ${failed} failed. Representative contrast checks are not full accessibility approval.`;
