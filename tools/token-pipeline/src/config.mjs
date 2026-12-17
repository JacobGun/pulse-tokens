import path from "node:path";
import { fileURLToPath } from "node:url";

export const PIPELINE_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  ".."
);
export const REPOSITORY_ROOT = path.resolve(PIPELINE_ROOT, "..", "..");

export const HISTORICAL_INPUT = path.join(
  PIPELINE_ROOT,
  "test",
  "fixtures",
  "historical",
  "Light.json"
);

export const CURRENT_CSS = path.join(
  REPOSITORY_ROOT,
  "packages",
  "tokens",
  "src",
  "pulse-light.css"
);

export const CURRENT_TYPOGRAPHY_CSS = path.join(
  REPOSITORY_ROOT,
  "packages",
  "tokens",
  "src",
  "typography.css"
);

export const CURRENT_SHAPE_CSS = path.join(
  REPOSITORY_ROOT,
  "packages",
  "tokens",
  "src",
  "shape.css"
);

export const CANDIDATE_DIRECTORY = path.join(
  PIPELINE_ROOT,
  ".generated",
  "web"
);
export const CANDIDATE_FILE = path.join(
  CANDIDATE_DIRECTORY,
  "pulse-light-candidate.css"
);

export const THEME_DEFINITION = {
  label: "pulse",
  mode: "light",
  contrast: "default"
};

export const EXPECTED_DRIFT_COUNTS = {
  candidateDeclarations: 309,
  sharedNames: 309,
  matchingValues: 31,
  differingValues: 278,
  historicalOnlyNames: 0,
  currentOnlyNames: 18
};
