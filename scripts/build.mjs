/**
 * Build the frontend for production (`nuxt build`): ensure the backend is
 * up, because Druxt reads the JSON:API index at build time, then build
 * through runNpm so Node 17+ gets the legacy OpenSSL provider webpack 4
 * needs - the same path `npm run start` takes when it has to build first.
 */

import { NUXT_DIR, ensureBackend, exitWithError, runNpm } from './lib.mjs'

async function main() {
  await ensureBackend()
  runNpm(['run', 'build'], { cwd: NUXT_DIR })
}

main().catch((error) => exitWithError(error.message))
