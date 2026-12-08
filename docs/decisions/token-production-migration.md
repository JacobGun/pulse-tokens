# Production token migration plan

**Status: proposed; production activation and the decisions below are pending
approval.** This document records the plan, not an authorization to change or
publish tokens.

## Verified facts

- Working source-of-truth decision: Figma Variables are the primary design
  source. Exported and normalized JSON is the reviewable interchange format,
  while CSS and future platform artifacts are derived outputs. This working
  decision does not itself authorize production publication.
- `@pulse/tokens` is version `0.0.1`; its only package export is
  [`index.css`](../../packages/tokens/index.css), which imports
  [`pulse-light.css`](../../packages/tokens/src/pulse-light.css) and the
  [M3 compatibility mapping](../../packages/tokens/src/mappings/pulse-m3-mapping.css).
  The current package entry exposes 373 distinct CSS custom properties: 327
  Light properties and 46 mapping properties. This is not a count of all
  custom properties in the repository; the entry's name inventory is in those
  two files.
- The current Figma color export produces six isolated candidates with 350
  declarations each. In the verified Light comparison, all 326 shared
  properties match the existing Light values both textually and semantically.
  The candidate workflow and its precision policy are documented in the
  [token pipeline README](../../tools/token-pipeline/README.md).
- The existing `--neutral-85: #d5d4d4` is not present in the Figma candidate.
  The candidate contains 24 additional properties: 11 category colors, 10 chart
  colors, and three priority colors. No direct in-repository consumers of
  these 25 names were found; external consumers have not been checked.
- [`shape.css`](../../packages/tokens/src/shape.css) and
  [`typography.css`](../../packages/tokens/src/typography.css) separately define
  10 shape and 75 typography properties; neither file is imported by the
  package entry or included in the 373. The React demo imports the Light and
  mapping files directly, so both package and direct-file use need consideration.
- The mapping references `--schemes-Secondary`, but the current Light CSS
  declares `--schemes-secondary`. Custom-property names are case-sensitive;
  the uppercase reference is not supplied by the current Light CSS.

## Proposed migration

1. Freeze the full 373-property package baseline and compare it with generated
   Light output. Preserve every existing Light name and value under `:root`,
   including the literal `--neutral-85: #d5d4d4`; do not silently substitute
   an alias whose cascade behavior could differ.
2. Keep the 24 additional Figma colors out of the default production contract
   until publication is explicitly approved. Assess global-name collisions
   and downstream overrides before exposing them.
3. Consider opt-in `data-ascom-theme` selectors, consistent with selectors
   already present in the M3 mapping. The six Figma modes are Light, Light High
   Contrast, Light Medium Contrast, Dark, Dark High Contrast, and Dark Medium
   Contrast. Candidates currently use `data-pulse-figma-mode`; they are not
   production selectors or evidence that these modes are ready to activate.
4. For an approved theme scope, redeclare the M3 mappings on that scope so
   `var()` references resolve against its colors. Root-only computed mappings
   can otherwise be inherited by nested themes with stale values. Test root
   and nested scopes, selector specificity, import order, and consumer
   overrides. Treat correction of `--schemes-Secondary` as a separately
   reviewed behavior change, not a silent migration fix.
5. Keep typography and shape as separate work until their unit, type,
   font-style, and semantic mappings have been reviewed.

## Unresolved decisions

The following all require explicit approval:

- Production theme selectors and distribution mechanism.
- Publication and default or opt-in exposure of the 24 additional colors.
- Activation and accessibility approval of Dark and contrast modes.
- M3 mapping changes, including the case-mismatched reference.
- Versioning, release strategy, and rollback procedure under the
  organization's `0.x` policy.

External consumers must be identified and consulted about package imports,
direct file imports, custom-property reads, overrides, and
`--neutral-85`. In-repository searches do not establish external
compatibility. Additional global CSS properties and selectors can collide with
consumer styles even when they are additive.

## Production activation requirements

- Design and engineering approve the relevant pending decisions and external
  consumer compatibility review.
- Preserve the package entry, existing file paths, all default-Light property
  names and values, and `--neutral-85`. Confirm direct-file imports as well
  as the package entry.
- Validate all configured modes, authored values, alias targets, cycles,
  name collisions, color precision, and deterministic generation. Review
  each mode independently; candidate generation is not parity approval.
- Run browser-level computed-style and accessibility tests for every approved
  mode, root and nested themes, M3 mappings, cascade and consumer overrides.
  Document the existing case mismatch and any approved change to its behavior.
- Publish with an approved version and rollout plan. Retain the previous
  package version and a tested way to disable opt-in themes and roll back
  without altering consumer configuration unexpectedly.
