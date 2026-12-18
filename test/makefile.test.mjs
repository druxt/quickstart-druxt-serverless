/**
 * Tests for the Drush passthrough in drupal/Makefile.
 *
 * `make drush <command>` refuses a command that shares its name with a make
 * target, and points at DRUSH_RUN_ARGS instead. Both halves are asserted with
 * `make -n`, so nothing runs and no backend is needed.
 */

import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const DRUPAL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'drupal')

function makeDryRun(...args) {
  const result = spawnSync('make', ['-n', '-C', DRUPAL_DIR, ...args], { encoding: 'utf8' })
  return { status: result.status, output: `${result.stdout}${result.stderr}` }
}

test('make drush refuses a command named like a make target', () => {
  const { status, output } = makeDryRun('drush', 'help')
  assert.notEqual(status, 0)
  assert.match(output, /`help` is also a make target/)
  assert.match(output, /DRUSH_RUN_ARGS="help"/)
})

test('the DRUSH_RUN_ARGS escape hatch runs that command', () => {
  const { status, output } = makeDryRun('drush', 'DRUSH_RUN_ARGS=help')
  assert.equal(status, 0, output)
  assert.match(output, /drush .* help/)
})

test('make drush passes an ordinary command through', () => {
  const { status, output } = makeDryRun('drush', 'status')
  assert.equal(status, 0, output)
  assert.match(output, /drush .* status/)
})
