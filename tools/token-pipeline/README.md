# Token pipeline

## Local Figma candidate snapshots

Create a local candidate from an explicit Figma Variables export:

```powershell
npm run tokens:figma:snapshot -- 'C:\private\export.json' 'C:\private\snapshots\candidate.json'
```

The output path must be absolute, outside this repository and its worktrees,
and in an existing trusted private directory. Paths containing symlinks or
junctions and existing destinations are rejected. The command validates the
export, writes deterministic normalized JSON and prints its SHA-256 checksum.
The checksum covers the exact UTF-8 output bytes, including the final newline.
It is a candidate identifier, not approval or a signature.

The command writes a temporary file in the output directory and uses a
same-filesystem hard link to create the destination without overwriting it.
Filesystems that cannot create hard links fail rather than falling back to an
unsafe write. Use an access-controlled directory: POSIX file modes are not a
substitute for Windows ACLs, and path checks assume trusted directories are
not concurrently replaced. Abnormal process or system termination may leave
a temporary file; inspect and remove only the specific file if necessary.
Exports and snapshots can contain private Figma metadata and must not be
committed or uploaded to this public repository.

The existing export validator checks configured collections, modes, required
values and alias targets and cycles. It does not comprehensively validate
literal values or alias type compatibility for every token type. A successful
snapshot is not production approval.

## Generate candidates from a snapshot

Supply the checksum recorded independently when the snapshot was created and
an explicit private configuration file:

```powershell
npm run tokens:figma:generate:snapshot -- 'C:\private\snapshots\candidate.json' '<sha256>' 'C:\private\new-candidates' 'C:\private\candidate-config.json'
```

The output directory must not exist; its parent must already exist and be
trusted and outside this repository and all its worktrees. Inputs and output
paths cannot contain symlinks or junctions. Use access-controlled directories
and Windows ACLs; path checks assume trusted directories are not concurrently
replaced. An I/O failure can leave a partial candidate directory; inspect and
remove only the specific files and directories yourself before retrying.

The configuration explicitly selects roles and cross-collection alias modes.
An empty mapping and role set is valid when no cross-collection selections or
semantic roles are needed:

```json
{
  "modeMappingsByPulseMode": {},
  "requiredRoles": [],
  "roleMappings": {}
}
```

For mappings, use the same format as the Android example below. An optional
`validationConfiguration` can supply explicit collection and mode IDs;
otherwise the existing Pulse export validation configuration is used.
The SHA-256 covers the exact snapshot bytes. A checksum verifies integrity
against the supplied value, not its authenticity or approval.

After schema, reference, alias-type and color validation, the command builds a color model
and writes six CSS files and a report in `web`, six XML files under
`android/values` and `android/values-night` plus an Android report, and one
Swift file and report in `ios`. The reports contain private IDs, names, aliases
and resolved values: keep the entire output private, and never upload it to
this public repository. Existing raw-export commands and candidates are
unaffected. This generates candidates, not packages or release approval.

To also generate Web typography, set `"includeWebTypography": true` in the
snapshot candidate configuration. This requires the Typescale and Font theme
Baseline collections and modes and adds `web/pulse-typography-candidate.css`
and `web/typography-report.json` to the same private directory. The report
includes typography validation counts and a comparison with production
typography CSS. Generation fails before creating the output directory if
typography validation or rendering fails. With the option omitted or false,
color-only snapshot behavior is unchanged.

To also generate Web shape, set `"includeWebShape": true`. The Shape Baseline
collection and mode are required; the option adds
`web/pulse-shape-candidate.css` and `web/shape-report.json` to the private
directory. The report includes validation counts, selected modes, and a
comparison with production shape CSS. Shape validation or rendering failure
prevents output directory creation. With the option omitted or false, existing
outputs are unchanged. The snapshot
workflow does not currently provide cross-collection shape alias mode mappings;
such aliases fail rather than using an inferred mode.

Set `"includeIosShape": true` to generate
`ios/PulseCornerRadius.generated.swift` and the private provenance report
`ios/shape-report.json`. This independently requires the Shape Baseline
collection and mode; it does not require the Web shape CSS comparison input.
When both shape options are enabled, they use the same validated shape model.
Invalid shape data or Swift identifiers prevent output directory creation.
Cross-collection shape alias mode mappings are not supported by this workflow.

Set `"includeIosXcassets": true` to additionally generate the iOS color
catalog under `ios/PulseColors.xcassets/` and a private
`ios/xcassets-report.json` with validation and provenance. The catalog uses
default light and dark colors only; no increased-contrast variants are emitted.
With it omitted or false, existing output is unchanged. Generated paths and
names are validated before the private output directory is created.

All four options can be enabled independently or together.

Programmatic callers of `buildSnapshotCandidates` must pass production
typography CSS as the fifth argument when typography is enabled and production
shape CSS as the sixth argument when shape is enabled (use `undefined` for the
fifth argument if typography is disabled). The separate publication-eligibility
and allowlisted package workflows are unchanged; these options do not approve
or package candidates for release.

## Assess publication eligibility

The programmatic `assessPublicationEligibility(bytes, expectedSha256,
configuration, allowlist)` API in `src/figma/publication-eligibility.mjs`
verifies and validates the snapshot and builds the existing six-theme model.
It does not write files, generate a package, or approve publication.

The explicit version 1 allowlist has this shape; IDs below are synthetic:

```json
{
  "schemaVersion": 1,
  "snapshotSha256": "<64-character-snapshot-sha256>",
  "outputVariableIds": ["synthetic-output"],
  "dependencyVariableIds": ["synthetic-dependency"]
}
```

The allowlist digest must match the independently supplied digest and exact
snapshot bytes. Output IDs must be colors in the Pulse color collection.
Dependency IDs permit alias resolution but are never included in the result.
IDs must exist and be unique across both lists. An output ID may also serve
as another output's dependency without being repeated in the dependency list.

Every allowlisted variable and its collection must explicitly have
`hiddenFromPublishing: false`; `true` and unknown (`null`) both fail. Every
alias dependency reached in any of the six configured themes must be
allowlisted, including cross-collection dependencies. Semantic roles are not
supported by this assessment: provide empty `requiredRoles` and `roleMappings`.
An explicitly empty output list returns no eligible IDs. The deterministic
result identifies the snapshot, eligible output IDs and assessed themes; it
contains private IDs and must remain private. It does not record or hash the
mode configuration: retain that configuration privately and reassess if it
changes.

Figma publication flags and a matching digest are not disclosure or release
approval. Existing private candidate generation is unaffected and does not
apply this eligibility assessment.

## Validate the RC.3 Web Dark allowlist

When approved private storage is available, supply absolute paths to the
private snapshot, configuration and snapshot-bound allowlist, plus the
public 326-name contract:

```powershell
node tools/token-pipeline/src/figma/web-dark-allowlist.mjs 'C:\private\snapshot.json' 'C:\private\configuration.json' 'C:\github-repos\pulse-tokens\tools\token-pipeline\contracts\web-dark-rc3.txt' 'C:\private\allowlist.json'
```

The allowlist uses the version 1 format above, with exactly 326 output IDs and
an empty dependency list. Its pinned SHA-256 is
`61ed41a41ab25c7dc9588d94f211d699313f23890ca371b4b87500d9bcde6147`.
Its canonical bytes use two-space JSON indentation, the field order shown
above, output IDs sorted by code-unit order, LF line endings and a final LF.
The validator also pins the RC.3 snapshot, configuration and contract hashes,
checks name-to-ID selection and publication eligibility in all six modes, and
compares Dark values with the recorded candidate. Its Dark value digest covers
each sorted contract name, a tab, its formatted value and an LF. The reference
digest is
`869b57fbe474ca534e44e1d27343ee2a0fe33d8b5813029d752075b6130a9188`,
derived from the existing Dark candidate with SHA-256
`9297154d4ebeb3045b8381f8f5ef2c18fdf9d81997add808c6a06beed7d3e440`.

The original configuration bytes are verified before non-color generation
flags are omitted for eligibility. Inputs must be regular files at absolute
paths without links. The command writes no files and reports no private IDs or
input contents; validation errors are deliberately sanitized. Its result is
eligibility-only, not independent review or release approval. Keep the
snapshot, configuration and allowlist private; an approved storage location
has not yet been established.

## Generate RC.3 Web Dark CSS

With the same four approved runtime inputs, the generator validates them and
writes the filtered stylesheet to standard output only:

```powershell
node tools\token-pipeline\src\figma\web-dark-css.mjs 'C:\private\snapshot.json' 'C:\private\configuration.json' 'C:\github-repos\pulse-tokens\tools\token-pipeline\contracts\web-dark-rc3.txt' 'C:\private\allowlist.json'
```

It emits the 326 contract names in sorted order under
`[data-pulse-figma-mode="dark"]`, using the pinned candidate values. Select
Dark on the root element after loading the existing Light stylesheet;
`--neutral-85` remains available from Light. General nested-theme behavior is
not supported. The command does not modify Light or write a release artifact.
Its output is a candidate, not publication approval. An approved private
storage location and release assembly and validation remain necessary.

## Private candidate package

The programmatic `createPrivateCandidatePackage` API in
`src/figma/candidate-package.mjs` creates a candidate directory, not a
published package. Use synthetic data only for current validation:

```js
import { createPrivateCandidatePackage } from "./tools/token-pipeline/src/figma/candidate-package.mjs";

createPrivateCandidatePackage({
  snapshotPath: "C:\\private\\synthetic-snapshot.json",
  snapshotSha256: "<independently-recorded-snapshot-sha256>",
  configurationPath: "C:\\private\\synthetic-config.json",
  configurationSha256: "<independently-recorded-config-sha256>",
  allowlist: syntheticAllowlist,
  outputPath: "C:\\private\\new-synthetic-candidates"
});
```

The version 1 `syntheticAllowlist` object has the format above. Both digests
cover the exact input bytes. The snapshot is validated and its one shared
model is assessed and rendered using the verified configuration. Only
eligible output IDs are rendered; dependencies are resolved but not emitted.
Empty output selections and semantic roles are rejected.

The new output directory contains six CSS files, six XML files, one Swift
file and a sanitized manifest with file hashes. It excludes inputs and private
reports, but token names and values remain visible in the platform files.
Keep the whole directory private. Snapshot and configuration digests and
other provenance must be retained separately in private storage; hashes
identify bytes but are not signatures or release approval.

Inputs and output must use absolute paths without symlinks or junctions. The
destination must not already exist, must be outside the repository and its
worktrees, and must have an existing trusted parent. Use private ACLs on
Windows and do not concurrently replace path components. Writes are
exclusive; a failure may leave partial files in the new directory, which the
error reports. The manifest is written last. No files are automatically
deleted and no upload or publication is performed.

## Release manifest validation

The standalone, pure `validateReleaseManifest(manifest, allowedPaths)` API in
`src/figma/release-manifest.mjs` validates a release manifest and returns a
copy, or throws an error. It does not create, approve, or publish a release.
Its version 1 schema contains exactly these fields:

```js
{
  schemaVersion: 1,
  releaseVersion: "0.1.0",
  sourceRevision: "<full-git-commit-sha>",
  artifacts: [{
    platform: "web",
    path: "web/index.css",
    format: "css",
    sha256: "<lowercase-64-character-sha256>"
  }]
}
```

`releaseVersion` must be a SemVer version. `sourceRevision` must be a full
40- or 64-digit hexadecimal Git commit SHA. `artifacts` must be non-empty and
sorted by path in ascending, case-sensitive code-unit order. Each path must
be a safe, normalized relative path using forward slashes; duplicate and
case-insensitively colliding paths are rejected. The SHA-256 must be lowercase
hexadecimal. Unknown fields, including approval status, are rejected.

The following paths are the entire supported release path policy:

| Platform | Format | Path |
| --- | --- | --- |
| web | css | `web/index.css` |
| web | css | `web/src/pulse-dark.css` |
| web | css | `web/src/pulse-light.css` |
| web | css | `web/src/mappings/pulse-m3-mapping.css` |
| web | css | `web/src/shape.css` |
| ios | swift | `ios/PulseCornerRadius.generated.swift` |
| ios | xcassets-json | `ios/PulseColors.xcassets/Contents.json` |
| ios | xcassets-json | `ios/PulseColors.xcassets/<asset>.colorset/Contents.json` |
| android | android-xml | `android/values/colors.generated.xml` |
| android | android-xml | `android/values-night/colors.generated.xml` |

RC.2 does not contain Web Dark CSS. RC.3 is planned to include it; this
path policy permits it but does not require it for any release version.

Each `<asset>` must be a safe XCAssets identifier: it starts with an ASCII
letter and contains only ASCII letters and digits. Windows reserved device
names and segments over 255 characters are rejected. Private snapshots,
credentials, provenance and validation reports, temporary files, typography,
and experimental outputs are outside this policy.

`allowedPaths` is a non-empty array of exact, independently selected release
paths. It must list every intended artifact, including each individual
colorset file; its order does not matter. The manifest paths must match it
exactly, and the fixed policy above still applies. Do not derive the trusted
allowlist solely from the manifest being validated.

This API does not access disk: it cannot detect extra actual files, symlinks,
private data disguised as an allowed artifact, incorrect file bytes or hashes,
or whether a revision exists. Artifact contents and disclosure also require
separate review and approval; a valid manifest is not approval.

## Private release assembly

The programmatic `assemblePrivateRelease` API in
`src/figma/release-assembler.mjs` assembles an explicitly selected inventory:

```js
assemblePrivateRelease({
  manifest: reviewManifest,
  allowedPaths: independentlySelectedPaths,
  webSourceRoot: "C:\\repo\\packages\\tokens",
  candidateSourceRoot: "C:\\private\\candidate-input",
  outputPath: "C:\\private\\new-release-candidate"
});
```

The manifest is validated before source files are accessed. For `web/...`
artifacts, the remaining path is read under `webSourceRoot`; `ios/...` and
`android/...` paths are read under `candidateSourceRoot`. Only roots needed
by the selected platforms are required. The selected files must match the
independently supplied exact allowlist and their manifest SHA-256 values.
Unselected source siblings are not scanned or copied; in particular, reports
and other private files in a candidate directory are not release inputs.

The absolute output path must be new, outside all repository worktrees and
selected source roots, and have an existing parent. Symlinks and junctions in
source paths and output ancestors are rejected. The output preserves each
artifact path and its exact bytes and adds a deterministic `manifest.json`.
After writing, the assembler enumerates the output and rechecks its exact
file inventory, manifest, and artifact digests. Files are created exclusively.

On ordinary write or validation failures, the new output directory is
removed. If cleanup itself fails or the output directory was replaced, an
error explicitly reports incomplete cleanup; inspect the specific output
path before retrying. Abrupt process or system termination can also leave a
partial directory. Use access-controlled source and output directories and
Windows ACLs; path and rollback checks assume their ancestors are not
concurrently replaced.

The assembler does not inspect unselected source files, authenticate a Git
revision, verify import dependencies, or establish that selected contents are
safe to disclose. Approval records must remain separate from the manifest;
assembly is neither release approval nor publication. No distribution or
publication workflow is provided by the assembler.

## Package a private release

Python 3.9 or later and Node.js are required. The packager reuses the release
manifest validator above. Supply the manifest digest recorded independently
when the bundle was reviewed:

```powershell
python tools\token-pipeline\scripts\package-release.py --source 'C:\private\release-bundle' --output-dir 'C:\private\new-package' --expected-manifest-sha256 '<manifest-sha256>'
```

The absolute output directory must not exist; its parent must exist, be
trusted and be outside the source and repository. Use access-controlled
directories and Windows ACLs, and do not concurrently replace path components.
The packager rejects links, junctions, unexpected files and directories,
missing files and incorrect hashes. It creates a sorted ZIP using fixed
timestamps and permissions and stored (uncompressed) entries, then extracts
it in an isolated temporary directory and rechecks the manifest, inventory and
hashes. The output also contains `SHA256SUMS.txt` for the ZIP. Use the same
Python version for reproducible archive bytes across environments.

Ordinary failures remove the newly created output; cleanup errors are
reported. Abrupt termination can leave temporary or partial files. The
manifest digest identifies bytes, not their authenticity or approval. The
packager derives the validator's allowlist from the supplied manifest; it
does not replace the independently selected allowlist and review used during
assembly, nor does it approve or publish a release.

Run the packaging tests separately from the Node test suite:

```powershell
python -m unittest discover -s tools\token-pipeline\test -p package_release_test.py -v
```

## Synthetic cross-platform workflow

The manually triggered **Synthetic platform candidates** GitHub Actions
workflow generates one seven-day artifact from an in-code synthetic fixture.
It contains six Web CSS files, six Android Views XML files, one Swift file, and
a sanitized manifest with file hashes. The fixture uses artificial token names
and values; the shared model's required Pulse mode IDs are retained for testing.
The workflow accepts no export, URL, credentials, or input arguments.

All three generators receive the same validated fixture. The workflow verifies
the allowlisted output and platform-specific color conversions before staging
it in the runner's temporary directory. It does not write existing candidates,
publish packages, or establish production readiness. CI artifacts and logs in
this public repository must never contain real Figma exports, private reports,
or internal token data. Android SDK and Apple SDK compilation is not performed.

## Shared Figma color model

`buildPulseColorModel(normalized, options)` in `src/figma/color-model.mjs`
derives six themes from a normalized Figma Variables response. Each theme
contains its stable ID, mode, contrast, Pulse mode ID, explicit
`collectionModeSelections`, resolved float RGBA colors, source variable IDs,
collection IDs, authored names and types, alias chains, and per-hop provenance.
RGB-only inputs are opaque; otherwise no channel is quantized in the model.
Formatting remains the responsibility of each platform.

Callers must supply `requiredRoles` (an array of unique role names) and
`roleMappings` (an object mapping each required role to exactly one variable
ID in the Pulse color collection). Missing, extra, ambiguous, or unknown
mappings fail; no role or color is inferred. Callers also supply
`modeMappingsByPulseMode` for cross-collection aliases, using the same format
as the Web workflow below. Web explicitly requires no roles today; this does
not validate a future native consumer's role coverage. Future emitters must
declare and validate their own required roles and platform identifiers.

The shared model validates all six Pulse modes, resolved color channels,
aliases and selected collection modes, and rejects duplicate current Web
identifiers. The export validator remains responsible for complete configured
collection and mode coverage; the model does not validate unrelated non-color
variables or establish production readiness.

## iOS XCAssets color candidate

`renderIosXcassetsCandidate(model)` in `src/figma/ios-xcassets-candidate.mjs`
returns in-memory `{ files, report }` from the shared color model. Each file
has a deterministic relative `path` and JSON `content` under
`PulseColors.xcassets`; the separate report retains source identity, semantic
roles, selected modes, aliases and provenance. The renderer itself does not
write files; the private snapshot workflow can include it by explicit opt-in.
It does not participate in publication packaging.

Each token and explicitly mapped role gets an ASCII camel-case color set,
with unqualified universal light-default and dark-luminosity dark-default sRGB
values. Components are decimal strings without 8-bit quantization. Source names
must use ASCII letters, digits, spaces, percent signs, underscores, hyphens
and slash-separated segments; unsafe names and case-insensitive collisions fail.
No increased-contrast variants are generated. Keep results from private Figma
data private.
Apple asset-catalog compilation and color-space behavior require separate
validation; this is a candidate, not publication approval.

## Figma Web typography candidate

`buildPulseTypographyModel(normalized)` produces the model consumed by
`renderTypographyWebCandidate(model, productionCss)` in
`src/figma/typography-web-candidate.mjs`. The renderer returns a candidate
filename, CSS, declarations, and a comparison report in memory; it does not
write files or modify production typography.

The candidate uses `:root` and `--type-{role-id}-{property}` names. Font
families must resolve to Inter; weights Regular, Medium, and SemiBold become
400, 500, and 600. Size, line height, and tracking are emitted in pixels.
Unsupported fonts and weights fail instead of being substituted.

The comparison reports matching names, expected weight-format differences,
numeric-format differences, actual value differences, and names present on
only one side. Candidate-only names do not establish publication approval.
Keep results derived from private Figma data private.

## Shared Figma shape model

`buildPulseShapeModel(normalized, { modeMappings })` in
`src/figma/shape-model.mjs` builds a platform-neutral model of the Shape
collection's Baseline mode. It returns source metadata, explicit collection
mode selections, and deterministically ordered `corners` with semantic IDs,
numeric values, source variable IDs and names, alias chains, and per-hop
provenance. Values must be finite non-negative FLOATs; `Corner/Full` remains
the number 1000, with no platform units or special conversion.

`modeMappings` is an optional object mapping alias target collection IDs to
explicit mode IDs. Cross-collection aliases require a mapping; no default mode
is inferred. Invalid mappings, names, semantic ID collisions, values, types,
missing targets and cycles fail. The model accepts `Corner/{name}` variables;
it does not assert a fixed list or count of corners and does not generate
platform candidates or modify production tokens. Keep models derived from
private Figma data private.

## Figma Web shape candidate

`renderShapeWebCandidate(model, productionCss)` in
`src/figma/shape-web-candidate.mjs` accepts the shared shape model and returns
a candidate filename, CSS, declarations, and comparison report in memory. It
does not write files or modify production shape tokens. Callers explicitly
supply the production CSS to compare.

The candidate uses `:root` and `--shape-corner-{id}` names, with finite,
non-negative numeric values emitted in pixels. The comparison reports exact
matches, numerically equivalent pixel formatting, differing values, and names
present on only one side. Unsupported value syntax is reported as differing
rather than assumed equivalent. This is a compatibility diagnostic, not
publication approval. Keep results derived from private Figma data private.

## Figma iOS Swift shape candidate

`renderShapeIosCandidate(model)` in `src/figma/shape-ios-candidate.mjs`
returns a Swift filename, source, and separate provenance report in memory.
The snapshot workflow can write these to a private directory by explicit
opt-in. It does not modify color candidates or participate in publication.
The source exposes `public` camel-case `CGFloat` constants in
`PulseCornerRadius`; values remain numeric, including 1000 for full. Invalid
values, reserved Swift identifiers, and case-insensitive naming collisions
fail. The report retains source identity, mode selections, aliases, and per-hop
provenance and must remain private. Apple SDK compilation requires separate
validation.

## Figma Web color candidates

This is an offline, color-only candidate workflow. It does not update
`packages/tokens`, publish tokens, or establish production parity. It does not
emit typography, shape, spacing, or other non-color variables.

Run the private Figma exporter and validate its JSON as described in
`tools/figma-variable-exporter/README.md`. From the repository root:

```powershell
npm run tokens:figma:generate:web -- 'C:\path\to\pulse-variables.json'
```

The command validates all configured collections and mode combinations with
the existing normalizer and validator, then emits six explicitly identified
Pulse color modes under the ignored `.generated/figma/web` directory. Each
file uses its own `data-pulse-figma-mode` selector. `report.json` contains
the validation summary, mode counts, source variable IDs and alias chains,
and Light/current declaration comparison. Keep the report private.

The output directory and filenames are fixed and validated before writing.
Existing output files are never overwritten: move or remove specific old
candidate files yourself before rerunning. The command does not modify the
input JSON or current production CSS.

Color values must have finite RGB and optional alpha channels between 0 and 1.
RGB-only values are opaque. RGB channels are rounded to the nearest 8-bit
integer: opaque colors use lowercase `#rrggbb`, while translucent colors use
`rgba(r, g, b, alpha)` with the original decimal alpha. RGB rounding can change
each normalized channel by up to 1/510; alpha is not quantized to a byte.

The report separately lists exact textual matches and semantic matches of
parsed numeric CSS color channels, with no tolerance, as well as differing,
candidate-only, and current-only names. Unsupported CSS color syntax and
duplicate declarations fail rather than being silently compared. These are
drift diagnostics, not production-parity approval.

If a color alias targets another collection, provide an explicit mapping for
that target collection for each Pulse mode that uses it. No default, Baseline,
or Wireframe mode is inferred. An optional second argument is a local JSON
file in this form:

```json
{
  "60796:0": {
    "target-collection-id": "target-mode-id"
  }
}
```

The collection and mode IDs in a real export must also match the existing
explicit exporter validation configuration. Missing mappings, missing values
or targets, cycles, incompatible types, and name collisions stop generation.

## Figma Android Views color candidates

This offline workflow creates color XML candidates and a private provenance
report. It does not create an Android project, build an AAR, publish packages,
or change production tokens or Web candidates.

```powershell
npm run tokens:figma:generate:android-views -- 'C:\path\to\pulse-variables.json'
npm run tokens:figma:generate:android-views -- 'C:\path\to\pulse-variables.json' 'C:\path\to\android-config.json'
```

The optional JSON configuration supplies explicit cross-collection mode
selections and semantic roles:

```json
{
  "modeMappingsByPulseMode": {
    "60796:0": { "target-collection-id": "target-mode-id" }
  },
  "requiredRoles": ["primary"],
  "roleMappings": { "primary": "source-variable-id" }
}
```

An omitted configuration requests no additional role resources. Every
configured role must map to exactly one variable ID; no role or color
fallback is inferred. The report records variable and collection IDs,
authored names, selected modes, aliases, and resolved float colors. Keep it
private.

The fixed ignored output directory is `.generated/figma/android-views`.
`values` contains Light, `values-night` contains Dark, and medium/high
contrast resources use `mc_`/`hc_` name prefixes. Android does not
automatically select the contrast-prefixed names: a consumer must explicitly
select them or use overlays. No overlays are generated here. Existing files
are never overwritten.

Every channel is validated between 0 and 1 and rounded to the nearest byte.
Colors use uppercase `#AARRGGBB`, including an opaque `FF` alpha. Each
channel, including alpha, can change by up to 1/510 after quantization.
Generated resource names are validated and collisions across all files in
each resource directory fail generation.

## Figma iOS Swift color candidates

This offline workflow creates one standalone Swift source file and a private
provenance report. It does not create or publish a Swift package, change
production tokens, or modify Web or Android candidates.

```powershell
npm run tokens:figma:generate:ios -- 'C:\path\to\pulse-variables.json'
npm run tokens:figma:generate:ios -- 'C:\path\to\pulse-variables.json' 'C:\path\to\ios-config.json'
```

The optional configuration has the same `modeMappingsByPulseMode`,
`requiredRoles`, and `roleMappings` fields as the Android workflow. Omit it
to request no additional semantic roles. Mappings must identify source
variable IDs; no role or color fallback is inferred.

The fixed ignored output directory is `.generated/figma/ios`. Existing files
are never overwritten. The Swift source exposes six explicit theme cases,
token identifiers, and exhaustive theme/token lookup returning `PulseRGBA`.
Its separate SwiftUI and UIKit conveniences use those same RGBA components;
SwiftUI does not depend on UIKit. Consumers must select the theme explicitly:
no automatic appearance or contrast mapping is provided.

Channels remain validated floating-point values without 8-bit quantization,
including alpha. Generated identifiers use ASCII camel case; invalid names,
reserved words, and case-insensitive or role/token collisions fail. The
private report preserves source IDs, authored names, selected modes, aliases,
resolved colors, and Swift identifiers. Keep the report private. Compilation
against the Apple SDK and color-space behavior require separate validation.

## Production CSS compatibility

The offline production contract test compares the package name, version and
exports, ordered entry imports, selectors, and ordered declarations with
`test/fixtures/production-css-contract.json`. The fixture captures the current
CSS as lines so that its values and selectors are reviewable. The test
normalizes line endings but preserves property and reference case. It rejects
duplicate properties across the imported stylesheets, unknown CSS syntax, and
additional imports, including generated candidates, shape, and typography.

Run the test directly with:

```powershell
node --test tools/token-pipeline/test/production-css-contract.test.mjs
```

The existing pipeline test command also includes it. Tests never update the
fixture. Changes to the public contract require a separately reviewed change
to the snapshot and tests; the version is intentionally pinned as part of this
baseline. The strict parser covers the current CSS subset, not arbitrary CSS.

The fixture records the active navigation label mapping to
`var(--schemes-on-secondary-container)`, matching the case-sensitive Light
snapshot token.

`contracts/web-dark-rc3.txt` freezes the 326 approved Dark override names from
the RC.2 Light contract, excluding the Light-defined `--neutral-85` fallback.
The contract test verifies its LF-only bytes and SHA-256; it does not generate
or release a Dark stylesheet.

## Browser theme validation

The standalone browser fixture loads the production package entry and the six
existing Figma color candidates. It does not generate candidates or modify
production CSS. All six candidate files must already exist under
`.generated/figma/web`; missing or inaccessible files are reported as failures.
They are ignored local artifacts and are not available in a fresh checkout.

From the repository root, using an existing Python installation:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/tools/token-pipeline/test/browser/theme-validation.html`
in a browser. Stop the server with Ctrl+C when finished. The server exposes the
repository to local processes, so do not use a public bind address.

The page shows pass/fail results for the 373-property production snapshot,
default Light before and after loading candidates, all six root modes, nested
and sibling scopes, inheritance, overrides, and M3 behavior. It verifies the
active navigation label mapping in root and existing nested theme scopes and
demonstrates a scoped mapping redeclaration only within a temporary test
element. Two representative text/background pairs are checked against 4.5:1
in each mode; this is not a full accessibility assessment or approval of any
candidate for production.
