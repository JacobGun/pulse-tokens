import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  RC3_POLICY,
  ValidationError,
  prepareWebDarkAllowlist,
  prepareWebDarkAllowlistBytes
} from "./web-dark-allowlist.mjs";

function render({ declarations }) {
  const body = declarations.map(({ name, value }) => `  ${name}: ${value};`).join("\n");
  return `[data-pulse-figma-mode="dark"] {\n${body}\n}\n`;
}

export function generateWebDarkCssBytes(inputs, policy) {
  return render(prepareWebDarkAllowlistBytes(inputs, policy));
}

export function generateRc3WebDarkCssBytes(inputs) {
  return generateWebDarkCssBytes(inputs, RC3_POLICY);
}

export function generateWebDarkCss(paths, policy) {
  return render(prepareWebDarkAllowlist(paths, policy));
}

export function generateRc3WebDarkCss(paths) {
  return generateWebDarkCss(paths, RC3_POLICY);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length !== 4) throw new ValidationError("Expected snapshot, configuration, contract and allowlist paths.");
    const css = generateRc3WebDarkCss({
      snapshotPath: args[0],
      configurationPath: args[1],
      contractPath: args[2],
      allowlistPath: args[3]
    });
    process.stdout.write(css);
  } catch (error) {
    const message = error instanceof ValidationError ? error.message : "Unexpected generation failure.";
    console.error(`Web Dark CSS generation failed: ${message}`);
    process.exitCode = 1;
  }
}
