import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { CURRENT_CSS } from "../config.mjs";
import { repositoryPaths, validateSnapshotOutputPath } from "./snapshot-cli.mjs";
import { parseJson, readPrivateFile } from "./snapshot-candidates.mjs";
import { prepareEligibleSnapshot } from "./publication-eligibility.mjs";
import { PULSE_COLOR_MODES, renderFigmaWebCandidates } from "./web-candidate.mjs";
import { ANDROID_VIEW_FILES, renderAndroidViewsCandidates } from "./android-views-candidate.mjs";
import { renderIosCandidates } from "./ios-candidate.mjs";

function sha256(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

export function buildPrivateCandidatePackage({
  snapshotBytes,
  snapshotSha256,
  configurationBytes,
  configurationSha256,
  allowlist,
  currentCss
}) {
  if (!Buffer.isBuffer(configurationBytes)) throw new Error("Configuration bytes are required.");
  if (typeof configurationSha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(configurationSha256)) {
    throw new Error("An independently supplied configuration SHA-256 checksum is required.");
  }
  if (sha256(configurationBytes) !== configurationSha256.toLowerCase()) {
    throw new Error("Configuration SHA-256 checksum mismatch.");
  }
  if (typeof currentCss !== "string") throw new Error("Current CSS is required for candidate comparison.");
  const configuration = parseJson(configurationBytes, "Configuration");
  const { model, validation, eligibility } = prepareEligibleSnapshot(
    snapshotBytes, snapshotSha256, configuration, allowlist
  );
  const selected = new Set(eligibility.eligibleVariableIds);
  if (selected.size === 0) throw new Error("A candidate package requires at least one eligible output.");
  const projected = {
    ...model,
    themes: model.themes.map((theme) => {
      const colors = theme.colors.filter(({ variableId }) => selected.has(variableId));
      if (colors.length !== selected.size || new Set(colors.map(({ variableId }) => variableId)).size !== selected.size) {
        throw new Error("Eligible output is incomplete in a color theme.");
      }
      return { ...theme, colors, roles: {} };
    })
  };

  let web;
  let android;
  let ios;
  try {
    web = renderFigmaWebCandidates(projected, currentCss, validation);
    android = renderAndroidViewsCandidates(projected, validation);
    ios = renderIosCandidates(projected, validation);
  } catch (error) {
    throw new Error("Candidate package rendering failed; check platform identifiers and colors.", { cause: error });
  }
  if (
    web.files.length !== PULSE_COLOR_MODES.length ||
    web.files.some((entry, index) => entry.file !== PULSE_COLOR_MODES[index].file || typeof entry.css !== "string") ||
    android.files.length !== ANDROID_VIEW_FILES.length ||
    android.files.some((entry, index) => entry.directory !== ANDROID_VIEW_FILES[index].directory ||
      entry.file !== ANDROID_VIEW_FILES[index].file || typeof entry.xml !== "string") ||
    ios.files.length !== 1 || ios.files[0].file !== "PulseColors.generated.swift" ||
    typeof ios.files[0].swift !== "string"
  ) {
    throw new Error("Incomplete platform candidate output.");
  }
  const files = [
    ...web.files.map(({ file, css }) => ({ path: `web/${file}`, content: css })),
    ...android.files.map(({ directory, file, xml }) => ({ path: `android/${directory}/${file}`, content: xml })),
    { path: "ios/PulseColors.generated.swift", content: ios.files[0].swift }
  ].sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  if (new Set(files.map((file) => file.path)).size !== 13) throw new Error("Duplicate candidate package path.");
  const manifest = {
    schemaVersion: 1,
    status: "candidate",
    files: files.map(({ path: file, content }) => ({ path: file, sha256: sha256(Buffer.from(content, "utf8")) }))
  };
  return { files, manifest: `${JSON.stringify(manifest, null, 2)}\n` };
}

export function createPrivateCandidatePackage({
  snapshotPath,
  snapshotSha256,
  configurationPath,
  configurationSha256,
  allowlist,
  outputPath
}) {
  const bundle = buildPrivateCandidatePackage({
    snapshotBytes: readPrivateFile(snapshotPath),
    snapshotSha256,
    configurationBytes: readPrivateFile(configurationPath),
    configurationSha256,
    allowlist,
    currentCss: fs.readFileSync(CURRENT_CSS, "utf8")
  });
  const destination = validateSnapshotOutputPath(outputPath, repositoryPaths());
  const rechecked = validateSnapshotOutputPath(destination.output, repositoryPaths());
  if (destination.canonicalParent !== rechecked.canonicalParent) {
    throw new Error("Candidate package parent changed during validation.");
  }
  fs.mkdirSync(destination.output, { mode: 0o700 });
  try {
    for (const parts of [["web"], ["android"], ["android", "values"], ["android", "values-night"], ["ios"]]) {
      fs.mkdirSync(path.join(destination.output, ...parts), { mode: 0o700 });
    }
    for (const { path: file, content } of [...bundle.files, { path: "manifest.json", content: bundle.manifest }]) {
      const target = path.join(destination.output, ...file.split("/"));
      fs.writeFileSync(target, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
      if (fs.readFileSync(target, "utf8") !== content) throw new Error("Candidate package verification failed.");
    }
  } catch (error) {
    throw new Error("Candidate package write failed; incomplete files may remain in the private output directory.", { cause: error });
  }
  return { outputPath: destination.output };
}
