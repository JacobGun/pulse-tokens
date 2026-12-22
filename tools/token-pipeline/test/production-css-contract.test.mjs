import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  parseImports,
  parseStylesheet
} from "./helpers/production-css-parser.mjs";

const root = new URL("../../../", import.meta.url);
const snapshot = JSON.parse(readFileSync(
  new URL("./fixtures/production-css-contract.json", import.meta.url),
  "utf8"
));
const fixture = {
  package: snapshot.package,
  entry: snapshot.entry.join("\n"),
  stylesheets: Object.fromEntries(
    Object.entries(snapshot.stylesheets).map(([path, lines]) => [path, lines.join("\n")])
  )
};
const lightPath = "./src/pulse-light.css";
const mappingPath = "./src/mappings/pulse-m3-mapping.css";

function readProduction() {
  const manifest = JSON.parse(readFileSync(
    new URL("packages/tokens/package.json", root), "utf8"
  ));
  return {
    package: {
      name: manifest.name,
      version: manifest.version,
      exports: manifest.exports
    },
    entry: readFileSync(new URL("packages/tokens/index.css", root), "utf8"),
    stylesheets: {
      [lightPath]: readFileSync(
        new URL("packages/tokens/src/pulse-light.css", root), "utf8"
      ),
      [mappingPath]: readFileSync(
        new URL("packages/tokens/src/mappings/pulse-m3-mapping.css", root), "utf8"
      )
    }
  };
}

function parseContract(input) {
  const imports = parseImports(input.entry);
  const seen = new Map();
  const stylesheets = Object.fromEntries(
    [lightPath, mappingPath].map((path) => [
      path,
      parseStylesheet(input.stylesheets[path], path, seen)
    ])
  );
  return { package: input.package, imports, stylesheets };
}

function assertContract(actual, expected = fixture) {
  const wanted = parseContract(expected);
  const result = parseContract(actual);
  assert.deepStrictEqual(result.package, wanted.package, "package name, version and exports");
  assert.deepStrictEqual(result.imports, wanted.imports, "ordered CSS imports");
  for (const path of [lightPath, mappingPath]) {
    assert.deepStrictEqual(
      result.stylesheets[path], wanted.stylesheets[path],
      `${path}: selectors and ordered declarations`
    );
  }
}

function declarations(rules) {
  return rules.flatMap((rule) => rule.declarations);
}

function mutateStylesheet(path, from, to) {
  const input = structuredClone(fixture);
  const original = input.stylesheets[path];
  assert.ok(original.includes(from), `mutation target exists: ${from}`);
  assert.equal(original.indexOf(from), original.lastIndexOf(from), "mutation target is unique");
  input.stylesheets[path] = original.replace(from, to);
  return input;
}

test("package name, version and exact export match the snapshot", () => {
  const actual = readProduction();
  assert.deepStrictEqual(actual.package, {
    name: "@pulse/tokens",
    version: "0.0.1",
    exports: { ".": "./index.css" }
  });
  assertContract(actual);
});

test("entry imports exactly Light then M3; shape, typography and candidates stay private", () => {
  assert.deepStrictEqual(parseImports(readProduction().entry), [lightPath, mappingPath]);
  for (const path of [
    "./src/shape.css",
    "./src/typography.css",
    "../../tools/token-pipeline/.generated/figma/web/light.css"
  ]) {
    const input = structuredClone(fixture);
    input.entry += `\n@import "${path}";`;
    assert.throws(() => assertContract(input), /ordered CSS imports/);
  }
});

test("snapshot preserves all 373 unique public properties and exact ordered values", () => {
  const actual = parseContract(readProduction());
  const light = declarations(actual.stylesheets[lightPath]);
  const mapping = declarations(actual.stylesheets[mappingPath]);
  assert.equal(light.length, 327);
  assert.equal(mapping.length, 46);
  assert.equal(new Set([...light, ...mapping].map(({ name }) => name)).size, 373);
  assertContract(readProduction());
});

test("RC.3 Dark allowlist matches the frozen Light contract", () => {
  const bytes = readFileSync(new URL("../contracts/web-dark-rc3.txt", import.meta.url));
  const text = bytes.toString("utf8");
  assert.match(text, /^(?:--[a-z0-9]+(?:-[a-z0-9]+)*\n)+$/);
  const names = text.slice(0, -1).split("\n");
  assert.equal(names.length, 326);
  assert.equal(new Set(names).size, 326);
  assert.deepStrictEqual(names, [...names].sort());

  const lightNames = declarations(parseStylesheet(fixture.stylesheets[lightPath], lightPath))
    .map(({ name }) => name);
  assert.ok(lightNames.includes("--neutral-85"));
  assert.deepStrictEqual(names, lightNames.filter((name) => name !== "--neutral-85").sort());
  assert.ok(!names.some((name) => /^--(?:category|chart|priority)-colors-/.test(name)));
  assert.equal(
    createHash("sha256").update(bytes).digest("hex"),
    "c28fc306afb3cdba182b9e3fe86721670876411001a063d700c06e273dbebd5c"
  );
});

test("legacy neutral-85 and active navigation mapping use valid case-sensitive references", () => {
  const actual = parseContract(readProduction());
  const light = declarations(actual.stylesheets[lightPath]);
  const mapping = declarations(actual.stylesheets[mappingPath]);
  assert.equal(light.find(({ name }) => name === "--neutral-85").value, "#d5d4d4");
  assert.equal(
    mapping.find(({ name }) => name === "--m3e-nav-item-active-label-text-color").value,
    "var(--schemes-on-secondary-container)"
  );
  assert.ok(light.some(({ name }) => name === "--schemes-on-secondary-container"));
  assert.ok(!light.some(({ name }) => name === "--schemes-Secondary"));
});

test("package export and version mutations fail", () => {
  for (const change of [
    (input) => { input.package.exports["."] = "./other.css"; },
    (input) => { input.package.exports["./extra"] = "./extra.css"; },
    (input) => { input.package.version = "0.0.2"; }
  ]) {
    const input = structuredClone(fixture);
    change(input);
    assert.throws(() => assertContract(input), /package name, version and exports/);
  }
});

test("reordered, missing and additional imports fail", () => {
  for (const entry of [
    `@import "${mappingPath}";\n@import "${lightPath}";`,
    `@import "${lightPath}";`,
    fixture.entry + '\n@import "./extra.css";'
  ]) {
    const input = structuredClone(fixture);
    input.entry = entry;
    assert.throws(() => assertContract(input), /ordered CSS imports/);
  }
});

for (const [name, path, from, to, message] of [
  ["missing declaration", lightPath, "  --neutral-85: #d5d4d4;", "", /ordered declarations/],
  ["unexpected declaration", lightPath, "  --neutral-85: #d5d4d4;", "  --neutral-85: #d5d4d4;\n  --unexpected: #000000;", /ordered declarations/],
  ["renamed property", lightPath, "--neutral-85:", "--neutral-renamed:", /ordered declarations/],
  ["changed value", lightPath, "--neutral-85: #d5d4d4;", "--neutral-85: #000000;", /ordered declarations/],
  ["duplicate declaration", lightPath, "  --neutral-85: #d5d4d4;", "  --neutral-85: #d5d4d4;\n  --neutral-85: #d5d4d4;", /duplicate declaration --neutral-85/],
  ["changed selector", lightPath, ":root {", ":host {", /selectors and ordered declarations/],
  [
    "changed var reference", mappingPath,
    "  --m3e-nav-item-active-label-text-color:\n    var(--schemes-on-secondary-container);",
    "  --m3e-nav-item-active-label-text-color:\n    var(--schemes-secondary);",
    /ordered declarations/
  ]
]) {
  test(`${name} mutation fails the contract`, () => {
    assert.throws(() => assertContract(mutateStylesheet(path, from, to)), message);
  });
}

test("duplicate names across production files fail", () => {
  const input = mutateStylesheet(
    mappingPath,
    "  --md-sys-color-primary:",
    "  --neutral-85: #d5d4d4;\n  --md-sys-color-primary:"
  );
  assert.throws(() => assertContract(input), /duplicate declaration --neutral-85/);
});

test("a transitive import in a production stylesheet fails the contract", () => {
  const input = structuredClone(fixture);
  input.stylesheets[lightPath] += '\n@import "./shape.css";';
  assert.throws(() => assertContract(input), /missing rule opening brace/);
});

test("declaration order changes fail the contract", () => {
  const input = mutateStylesheet(
    lightPath,
    "  --neutral-85: #d5d4d4;\n  --schemes-primary: #196967;",
    "  --schemes-primary: #196967;\n  --neutral-85: #d5d4d4;"
  );
  assert.throws(() => assertContract(input), /ordered declarations/);
});

test("line endings do not affect imports, selectors or values", () => {
  const input = structuredClone(fixture);
  input.entry = input.entry.replace(/\r\n?|\n/g, "\r\n");
  for (const path of [lightPath, mappingPath]) {
    input.stylesheets[path] = input.stylesheets[path].replace(/\r\n?|\n/g, "\r\n");
  }
  assertContract(input);
});

test("parser handles comments, escaped strings, parentheses and multiline values", () => {
  const parsed = parseStylesheet(
    '/* before */ :root { --Mixed-Case: func(\n "a; } /* literal */ \\"quoted\\"", var(--other)); /* after */ }'
  );
  assert.deepStrictEqual(parsed, [{
    selectors: [":root"],
    declarations: [{
      name: "--Mixed-Case",
      value: 'func(\n "a; } /* literal */ \\"quoted\\"", var(--other))'
    }]
  }]);
  assert.deepStrictEqual(parseImports('/* comment */ @import "./a.css";'), ["./a.css"]);
});

test("malformed CSS is rejected rather than skipped", () => {
  for (const css of [
    ":root { --x: #000;",
    ":root { --x: #000 }",
    ":root { --x: rgba(1, 2, 3; }",
    ':root { --x: "unterminated; }',
    ":root { /* unterminated",
    ":root { --x: ); }",
    ":root { --x: ; }"
  ]) {
    assert.throws(() => parseStylesheet(css), Error, css);
  }
});

test("unsupported CSS and transitive imports are rejected", () => {
  for (const css of [
    "@media screen { :root { --x: #000; } }",
    ':root { @import "./extra.css"; }',
    ":root { color: red; }",
    ":root { --x: #000; & div { --y: #fff; } }",
    ":root { --x: #000; } @import './extra.css';",
    ":root { --x: [unsupported]; }"
  ]) {
    assert.throws(() => parseStylesheet(css), Error, css);
  }
  assert.throws(() => parseImports('@import url("./a.css");'), /unsupported or malformed/);
  assert.throws(() => parseImports(':root { --x: #000; }'), /unsupported or malformed/);
});
