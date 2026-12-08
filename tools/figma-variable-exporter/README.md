# Pulse Variables Exporter

This private Figma Design development plugin exports the current file's local
collections and variables, including ones hidden from publishing. It only uses
read methods in the Figma Plugin API. There is no build, network access, REST
API, access token, or telemetry. Keep both the plugin and its exports internal.

## Install in Figma Desktop

1. A maintainer uses **Plugins > Development > New Plugin...** in a Figma
   Design file to obtain a Figma-assigned plugin ID. Replace
   `<Figma-assigned-plugin-id>` in [manifest.json](./manifest.json) with that
   ID before importing; the placeholder is not a valid plugin ID. Reuse the
   assigned ID for subsequent installs.
2. In Figma Desktop, open the source Pulse library file with the local
   variables. Select **Plugins > Development > Import new plugin from
   manifest...** and select this directory's manifest, not the manifest inside
   Figma's generated template folder. Use the plugin's entry under
   **Plugins > Development** to run it. This is separate from Figma Dev Mode.
3. Click **Export variables**. The UI reports local reads, processing, remote
   dependencies, and JSON preparation. The remote discovered count can grow.
   Review the final counts or error, then click **Download JSON** to save
   `pulse-variables.json`.

If no progress arrives for 30 seconds, the UI warns that the export may be
stalled. This does not cancel an outstanding Figma request. Close and reopen
the plugin to retry after a stall or failure; late results cannot enable the
download. The warning can also appear during an unusually slow legitimate read.

Development import works on Figma Organization, subject to your organization's
plugin policies. Share the source privately with authorized teammates for
local import. Do not publish the plugin.

## What is exported

The JSON is `{ "status": 200, "error": false, "meta": { "variableCollections": {}, "variables": {} } }`
with collections and variables keyed by their original IDs. It includes the
original collection, variable, and mode names, keys, default mode IDs,
descriptions, scopes, remote and publishing flags, and the complete authored
`valuesByMode` map. No modes are selected or filled in during export.

Aliases stay as `{ "type": "VARIABLE_ALIAS", "id": "..." }`. The plugin follows
references, including transitive ones, and adds only reachable dependency
variables and their collections when Figma exposes them by ID. Counts include
those dependencies. A missing target or collection blocks the download and
shows an error. The plugin does not import library variables or flatten aliases.

## Validate offline

From the repository root, using Node.js:

```powershell
node .\tools\figma-variable-exporter\validate-export.mjs 'C:\path\to\pulse-variables.json'
node --test .\tools\figma-variable-exporter\test\exporter-contract.test.mjs
```

The checker reads the downloaded file and uses the existing normalizer, mode
selector, and alias validator. Its default configuration explicitly identifies
the four Pulse collections and their current mode IDs, including all six
Pulse 0.2 modes and both Font theme modes. It requires distinct configured
Light and Dark IDs only for Pulse 0.2, and an authored value for every
variable in every mode of its collection.

The checker validates aliases across all 12 Font theme and Pulse mode
combinations. These selections are validation contexts only: they do not
change values, resolve aliases, or modify the export. The report lists each
collection's original mode IDs and names and the number of combinations
checked. Missing or unconfigured collections or modes, missing values,
unresolved aliases, and alias cycles fail validation. Update the explicit
configuration when the Figma collection or mode IDs change; adding a
multi-mode collection increases the number of combinations multiplicatively.
The exported `validateExport` function also accepts an explicit configuration
for synthetic data. The checker only prints a report; it does not write
normalized JSON or generate production tokens.

The contract tests run against a mock Figma Plugin API without Figma or a network
connection. They do not test the desktop download dialog.
