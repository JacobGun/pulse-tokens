# React + TypeScript + Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

## Test a private token release

The demo normally uses workspace colors and M3 mappings. To test an assembled
release instead, set `PULSE_RC_WEB_DIR` to the absolute path of the `web`
directory inside the release bundle. Replace the example path below with your
release's path, then run from the repository root in PowerShell:

```powershell
$env:PULSE_RC_WEB_DIR = 'C:\private\pulse-tokens-release\web'
pnpm --filter react-demo dev
```

For an RC-backed production build, run with the same variable set:

```powershell
pnpm --filter react-demo build
```

The Web directory must contain these files:

- `index.css`
- `src/pulse-light.css`
- `src/mappings/pulse-m3-mapping.css`
- `src/shape.css`

An invalid directory or missing required file fails the opted-in server or
build rather than falling back to workspace tokens. Release files are read in
place and are not changed. Shape tokens are loaded, but are not mapped to M3
component shape tokens.

Stop the development server and remove the variable to restore workspace tokens
for subsequent development servers and builds:

```powershell
Remove-Item Env:PULSE_RC_WEB_DIR
```

Preview serves the previously built output; setting or removing the variable
when starting preview does not change that output. Rebuild without the variable
to preview workspace tokens.

These commands verify a release candidate; they do not approve it for production
publication.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```

You can also install [eslint-plugin-react-x](https://npmx.dev/package/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://npmx.dev/package/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```
