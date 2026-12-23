/**
 * Stop the backend and wipe the throwaway SQLite database - the root-level
 * equivalent of `make reset` in drupal/Makefile. Re-run `npm run setup`
 * for a fresh site.
 */

import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_DB_FILE,
  DRUPAL_DIR,
  SERVER_LOG_FILE,
  SERVER_PID_FILE,
  backendInfo,
  exitWithError,
  provisionedDbFile,
  readEnv,
  runDevtools,
} from './lib.mjs'

// The database provision installed. Without one, the same precedence as
// drupal/.devtools: environment, then .env, then default - and the same
// base for a relative path, which is drupal/.
const dbFile =
  provisionedDbFile() ||
  path.resolve(DRUPAL_DIR, process.env.DB_FILE || readEnv().DB_FILE || DEFAULT_DB_FILE)
const logFile = SERVER_LOG_FILE
const pidFile = SERVER_PID_FILE

try {
  const backend = backendInfo()

  if (backend.url && !backend.managed) {
    console.log(
      `Backend ${backend.url} is external (${backend.ddev ? 'DDEV' : 'remote'}) - reset it with its own tooling.`
    )
    if (backend.ddev) {
      console.log('From drupal/: ddev drupal-install && ddev druxt-add-consumer')
    }
    process.exit(0)
  }

  runDevtools('stop')
  fs.rmSync(dbFile, { force: true })
  fs.rmSync(logFile, { force: true })
  fs.rmSync(pidFile, { force: true })
  console.log(`Removed ${dbFile}`)
  console.log('')
  console.log('Run `npm run setup` (or `make setup`) for a fresh site.')
} catch (error) {
  exitWithError(error.message)
}
