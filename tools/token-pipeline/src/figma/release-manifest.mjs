const MANIFEST_FIELDS = ["schemaVersion", "releaseVersion", "sourceRevision", "artifacts"];
const ARTIFACT_FIELDS = ["platform", "path", "format", "sha256"];
const PLATFORMS = new Set(["web", "ios", "android"]);
const FORMATS = new Set(["css", "xcassets-json", "swift", "android-xml"]);
const FIXED_PATHS = new Map([
  ["web/index.css", ["web", "css"]],
  ["web/src/pulse-dark.css", ["web", "css"]],
  ["web/src/pulse-light.css", ["web", "css"]],
  ["web/src/mappings/pulse-m3-mapping.css", ["web", "css"]],
  ["web/src/shape.css", ["web", "css"]],
  ["ios/PulseCornerRadius.generated.swift", ["ios", "swift"]],
  ["ios/PulseColors.xcassets/Contents.json", ["ios", "xcassets-json"]],
  ["android/values/colors.generated.xml", ["android", "android-xml"]],
  ["android/values-night/colors.generated.xml", ["android", "android-xml"]]
]);
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$(?![\s\S])/;
const RESERVED_SEGMENT = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;
const COLORSET_PATH = /^ios\/PulseColors\.xcassets\/[a-zA-Z][a-zA-Z0-9]*\.colorset\/Contents\.json$(?![\s\S])/;

function requireFields(value, fields, label) {
  if (
    !value || typeof value !== "object" || Array.isArray(value) ||
    Reflect.ownKeys(value).length !== fields.length ||
    Reflect.ownKeys(value).some((key) => !fields.includes(key)) ||
    fields.some((field) => !Object.hasOwn(value, field))
  ) {
    throw new Error(`${label} must contain exactly the required fields.`);
  }
}

function validatePath(filePath) {
  if (
    typeof filePath !== "string" || !filePath ||
    filePath.split("/").some((segment) =>
      !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$(?![\s\S])/.test(segment) ||
      segment.endsWith(".") || segment.length > 255 || RESERVED_SEGMENT.test(segment))
  ) {
    throw new Error("Artifact paths must be safe normalized relative paths using forward slashes.");
  }
}

function pathType(filePath) {
  const fixed = FIXED_PATHS.get(filePath);
  if (fixed) return fixed;
  if (COLORSET_PATH.test(filePath)) return ["ios", "xcassets-json"];
  throw new Error(`Artifact path is not supported by the release policy: ${filePath}`);
}

function validateAllowlist(allowedPaths) {
  if (!Array.isArray(allowedPaths) || allowedPaths.length === 0) {
    throw new Error("A non-empty exact artifact path allowlist is required.");
  }
  const paths = new Set();
  const foldedPaths = new Set();
  for (const filePath of allowedPaths) {
    validatePath(filePath);
    pathType(filePath);
    const folded = filePath.toLowerCase();
    if (foldedPaths.has(folded)) throw new Error("Duplicate or case-colliding allowlist paths.");
    paths.add(filePath);
    foldedPaths.add(folded);
  }
  return paths;
}

export function validateReleaseManifest(manifest, allowedPaths) {
  requireFields(manifest, MANIFEST_FIELDS, "Release manifest");
  if (manifest.schemaVersion !== 1) throw new Error("Release manifest schemaVersion must be 1.");
  if (typeof manifest.releaseVersion !== "string" || !SEMVER.test(manifest.releaseVersion)) {
    throw new Error("Release version must be a valid semantic version.");
  }
  if (typeof manifest.sourceRevision !== "string" || !/^(?:[a-fA-F0-9]{40}|[a-fA-F0-9]{64})$(?![\s\S])/.test(manifest.sourceRevision)) {
    throw new Error("Source revision must be a full Git commit SHA.");
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new Error("Release manifest must contain a non-empty artifacts array.");
  }
  const allowlist = validateAllowlist(allowedPaths);
  const seen = new Set();
  let previousPath;
  const artifacts = [];
  for (const artifact of manifest.artifacts) {
    requireFields(artifact, ARTIFACT_FIELDS, "Artifact");
    if (!PLATFORMS.has(artifact.platform)) throw new Error("Unsupported artifact platform.");
    if (!FORMATS.has(artifact.format)) throw new Error("Unsupported artifact format.");
    validatePath(artifact.path);
    const folded = artifact.path.toLowerCase();
    if (seen.has(folded)) throw new Error("Duplicate or case-colliding artifact paths.");
    seen.add(folded);
    const [platform, format] = pathType(artifact.path);
    if (artifact.platform !== platform || artifact.format !== format) {
      throw new Error("Artifact platform and format must match its supported path.");
    }
    if (!allowlist.has(artifact.path)) throw new Error("Artifact path is not in the exact allowlist.");
    if (typeof artifact.sha256 !== "string" || !/^[a-f0-9]{64}$(?![\s\S])/.test(artifact.sha256)) {
      throw new Error("Artifact SHA-256 must be 64 lowercase hexadecimal characters.");
    }
    if (previousPath !== undefined && previousPath >= artifact.path) {
      throw new Error("Artifacts must be ordered by path in ascending code-unit order.");
    }
    previousPath = artifact.path;
    artifacts.push({ platform: artifact.platform, path: artifact.path, format: artifact.format, sha256: artifact.sha256 });
  }
  if (seen.size !== allowlist.size) throw new Error("Manifest paths must exactly match the artifact allowlist.");
  return {
    schemaVersion: 1,
    releaseVersion: manifest.releaseVersion,
    sourceRevision: manifest.sourceRevision,
    artifacts
  };
}
