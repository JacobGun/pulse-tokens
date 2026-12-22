import { realpathSync, statSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig, normalizePath, searchForWorkspaceRoot } from 'vite'

export default defineConfig(({ isPreview }) => {
  const releaseWebDir = process.env.PULSE_RC_WEB_DIR
  if (isPreview || releaseWebDir === undefined) {
    return { plugins: [react()] }
  }

  if (!isAbsolute(releaseWebDir)) {
    throw new Error('PULSE_RC_WEB_DIR must be an absolute path to the release web directory')
  }

  const webDir = realpathSync(releaseWebDir)
  const releaseIndex = join(webDir, 'index.css')
  const releaseShape = join(webDir, 'src', 'shape.css')
  const releaseLight = join(webDir, 'src', 'pulse-light.css')
  const releaseMapping = join(webDir, 'src', 'mappings', 'pulse-m3-mapping.css')
  for (const file of [releaseIndex, releaseShape, releaseLight, releaseMapping]) {
    if (!statSync(file).isFile()) {
      throw new Error(`Release CSS is not a file: ${file}`)
    }
  }

  return {
    plugins: [react()],
    // Keep the demo imports unchanged: the release index includes both colors and mappings.
    resolve: {
      alias: [
        { find: '../../../packages/tokens/src/pulse-light.css', replacement: normalizePath(releaseIndex) },
        { find: '../../../packages/tokens/src/mappings/pulse-m3-mapping.css', replacement: normalizePath(releaseShape) },
      ],
    },
    server: {
      fs: { allow: [searchForWorkspaceRoot(process.cwd()), webDir] },
    },
  }
})
