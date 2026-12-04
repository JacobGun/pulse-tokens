 
import fs from "node:fs";
import { buildThemeModel, buildThemeBundle } from "./theme-model.mjs";

export function assertThemeFilesExist(themeDefs) {
  for (const def of themeDefs) {
    if (!fs.existsSync(def.filePath)) {
      throw new Error(`Missing token file: ${def.filePath}`);
    }
  }
}

export function loadThemeModels(themeDefs) {
  assertThemeFilesExist(themeDefs);

  return themeDefs.map((def) => {
    const rawJson = JSON.parse(fs.readFileSync(def.filePath, "utf8"));
    return buildThemeModel({
      filePath: def.filePath,
      label: def.label,
      mode: def.mode,
      contrast: def.contrast,
      rawJson
    });
  });
}

export function loadThemeBundle(themeDefs) {
  const models = loadThemeModels(themeDefs);
  return buildThemeBundle(models);
}
