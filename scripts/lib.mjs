/**
 * Shared helpers for the repository-root npm scripts (scripts/*.mjs).
 *
 * Runs on plain Node (>= 16, see .nvmrc / mise.toml) with zero npm
 * dependencies: the root package.json intentionally has none, so
 * `npx giget gh:druxt/quickstart my-site --install` stays fast and
 * nothing can hoist over or conflict with nuxt/'s dependency tree.
 */

import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
export const DRUPAL_DIR = path.join(ROOT, 'drupal')
export const NUXT_DIR = path.join(ROOT, 'nuxt')
export const ENV_FILE = path.join(ROOT, '.env')
export const SETUP_LOCK_DIR = path.join(ROOT, '.setup.lock')
export const SETUP_RECOVERY_DIR = path.join(ROOT, '.setup.lock.recovery')
// This checkout's backend runtime files - the same paths runtime_dir()
// in drupal/.devtools/helpers.php uses.
export const RUNTIME_DIR = path.join(DRUPAL_DIR, '.data')
export const DEFAULT_DB_FILE = path.join(RUNTIME_DIR, 'site.sqlite')
export const SERVER_LOG_FILE = path.join(RUNTIME_DIR, 'php-server.log')
export const SERVER_PID_FILE = path.join(RUNTIME_DIR, 'php-server.pid')

/**
 * What to tell a Windows user instead of failing midway: the local
 * backend runs a PHP built-in server managed with nohup, lsof, ps and
 * kill, and provisioning generates OAuth keys through OpenSSL, none of
 * which works on Windows outside a Linux environment.
 */
export const WINDOWS_HELP = [
  'The local PHP backend is not supported on Windows directly.',
  '',
  'Pick one of these instead - all three run this repo unchanged:',
  '',
  '  - Dev container: open this folder in VS Code and "Reopen in',
  '    Container", or run `devpod up .`. Everything is set up for you.',
  '  - WSL2: clone and run the same commands inside your Linux distro.',
  '  - DDEV or Lando: start the container backend, put its URL in',
  '    BASE_URL in .env, then run `npm run setup` for the frontend.',
  '',
  'See the Windows section of README.md.',
].join('\n')

/**
 * The setup lock: two setups in one checkout corrupt nuxt/node_modules
 * and drupal/vendor (two npm/composer processes race in the same dirs).
 * The realistic collision: a dev container's automatic post-create setup
 * still running when the user follows an error message that says to run
 * `npm run setup`.
 */
function readSetupLock() {
  try {
    return JSON.parse(fs.readFileSync(path.join(SETUP_LOCK_DIR, 'lock.json'), 'utf8'))
  } catch {
    return null
  }
}

function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it exists, it just belongs to another user.
    return error.code === 'EPERM'
  }
}

/**
 * Remove a stale lock, but only the one that was found stale.
 *
 * Checking the lock and removing it are two steps, so two setups that
 * both see the same stale lock could interleave: one removes it and takes
 * a fresh lock, then the other removes that live lock. The recovery lock
 * makes the recheck-and-remove exclusive, and the recheck only removes a
 * lock still naming the same dead owner. A contender that loses the
 * recovery lock leaves the lock alone and reports it held.
 */
function clearStaleSetupLock(stale) {
  try {
    fs.mkdirSync(SETUP_RECOVERY_DIR)
  } catch {
    return false
  }
  try {
    const current = readSetupLock()
    if (
      !current ||
      current.pid !== stale.pid ||
      current.startedAt !== stale.startedAt ||
      processAlive(current.pid)
    ) {
      return false
    }
    fs.rmSync(SETUP_LOCK_DIR, { recursive: true, force: true })
    return true
  } finally {
    fs.rmSync(SETUP_RECOVERY_DIR, { recursive: true, force: true })
  }
}

export function setupLockInfo() {
  const raw = readSetupLock()
  if (!raw) {
    // Directory without a readable lock.json: either mid-write by the
    // other setup, or debris - treat as held, staleness can't be proven.
    return fs.existsSync(SETUP_LOCK_DIR) ? { pid: null, startedAt: null } : null
  }
  if (processAlive(raw.pid)) {
    return raw
  }
  // The owning process is gone (crash, container rebuild) - stale.
  return clearStaleSetupLock(raw) ? null : raw
}

export function acquireSetupLock() {
  setupLockInfo() // clears a stale lock as a side effect
  try {
    fs.mkdirSync(SETUP_LOCK_DIR) // atomic: exactly one contender wins
  } catch {
    return false
  }
  heldLock = { pid: process.pid, startedAt: Date.now() }
  fs.writeFileSync(path.join(SETUP_LOCK_DIR, 'lock.json'), JSON.stringify(heldLock))
  process.on('exit', releaseSetupLock)
  return true
}

/** The lock this process took, until it releases it. */
let heldLock = null

/**
 * Release this process's lock, and only that one. Another setup may take
 * the lock between this release and this process's exit, so the exit
 * handler is removed here, and a lock naming another owner is left alone.
 */
export function releaseSetupLock() {
  process.removeListener('exit', releaseSetupLock)
  if (!heldLock) {
    return
  }
  const current = readSetupLock()
  // A directory with no readable lock.json is another setup's, mid-write.
  if (current?.pid === heldLock.pid && current.startedAt === heldLock.startedAt) {
    fs.rmSync(SETUP_LOCK_DIR, { recursive: true, force: true })
  }
  heldLock = null
}

function describeLockAge(lock) {
  if (!lock || !lock.startedAt) {
    return ''
  }
  return ` (started ${Math.max(1, Math.round((Date.now() - lock.startedAt) / 60000))} min ago)`
}

export function setupLockContentionMessage() {
  return (
    `another setup is already running in this checkout${describeLockAge(setupLockInfo())}.\n` +
    '  In a dev container that is the automatic post-create setup - let it\n' +
    '  finish. Two setups at once corrupt nuxt/node_modules and drupal/vendor.\n' +
    '  If that setup crashed, delete .setup.lock/ (and .setup.lock.recovery/,\n' +
    '  if present) and re-run.'
  )
}

export const IS_WINDOWS = process.platform === 'win32'

// npm is npm.cmd on Windows, and .cmd files must be spawned via a shell.
const NPM = IS_WINDOWS ? 'npm.cmd' : 'npm'
const needsShell = (command) => IS_WINDOWS && /\.(cmd|bat|exe)$/i.test(command)

/**
 * The Druxt logo, as used by the druxt.js Gitpod welcome screen.
 */
export const SPLASH = `
██████╗ ██████╗ ██╗   ██╗██╗  ██╗████████╗     ██╗███████╗
██╔══██╗██╔══██╗██║   ██║╚██╗██╔╝╚══██╔══╝     ██║██╔════╝
██║  ██║██████╔╝██║   ██║ ╚███╔╝    ██║        ██║███████╗
██║  ██║██╔══██╗██║   ██║ ██╔██╗    ██║   ██   ██║╚════██║
██████╔╝██║  ██╗╚██████╔╝██╔╝ ██╗   ██║██╗╚█████╔╝███████║
╚═════╝ ╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝   ╚═╝╚═╝ ╚════╝ ╚══════╝
`

/**
 * Parse the repository-root .env into a plain object ({} when absent).
 *
 * The file is written by drupal/.devtools (start writes BASE_URL) - it
 * is not parsed with a dependency, just enough of the dotenv format for
 * KEY=VALUE lines.
 */
export function readEnv() {
  let contents
  try {
    contents = fs.readFileSync(ENV_FILE, 'utf8')
  } catch {
    return {}
  }

  const env = {}
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (!match) continue
    env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2')
  }
  return env
}

/**
 * The top-level `name` in a DDEV or Lando config, or null when the file is
 * missing or the name can't be read. Quotes and a trailing comment are both
 * valid YAML there.
 */
export function projectName(file) {
  try {
    const match = fs
      .readFileSync(file, 'utf8')
      .match(/^name:[ \t]*(['"]?)([^\s'"#]+)\1[ \t]*(?:[ \t]#.*)?\r?$/m)
    return match ? match[2] : null
  } catch {
    return null
  }
}

/** The host of the DDEV project committed in drupal/, or null. */
export function ddevProjectHost() {
  const name = projectName(path.join(DRUPAL_DIR, '.ddev', 'config.yaml'))
  return name && `${name}.ddev.site`
}

/** The host of the Lando project committed in drupal/, or null. */
export function landoProjectHost() {
  const name = projectName(path.join(DRUPAL_DIR, '.lando.yml'))
  return name && `${name}.lndo.site`
}

/**
 * Refuse a DDEV or Lando BASE_URL that isn't the project in drupal/.
 *
 * `ddev drush` and `lando drush` always target the project in drupal/, so
 * a BASE_URL naming another one would silently run against the wrong
 * site. A project name that can't be read is refused too: without it
 * there is nothing to compare.
 */
export function requireOwnProject(backend) {
  const [tool, file, expected] = backend.lando
    ? ['Lando', 'drupal/.lando.yml', landoProjectHost()]
    : ['DDEV', 'drupal/.ddev/config.yaml', ddevProjectHost()]
  if (!expected) {
    exitWithError(
      `Unable to read the ${tool} project name from ${file} - refusing to run without checking that BASE_URL (${backend.url}) names this project.`
    )
  }
  if (backend.host !== expected) {
    exitWithError(
      `BASE_URL (${backend.url}) names a different ${tool} project than ${file} (${expected}) - refusing to run against the wrong site.`
    )
  }
}

/**
 * The SQLite file .devtools/provision installed the site into, or null.
 *
 * Provision takes DB_FILE from its own invocation and writes the result to
 * settings.local.php, so that file is the one record of which database
 * Drupal uses. Resolving DB_FILE again could name a different file.
 */
export function provisionedDbFile() {
  try {
    const settings = fs.readFileSync(
      path.join(DRUPAL_DIR, 'web', 'sites', 'default', 'settings.local.php'),
      'utf8'
    )
    const match = settings.match(/'database' => '((?:[^'\\]|\\.)*)'/)
    const file = match && match[1].replace(/\\(['\\])/g, '$1')
    // A relative path depends on Drupal's working directory, not ours.
    return file && path.isAbsolute(file) ? file : null
  } catch {
    return null
  }
}

/**
 * Classify the backend that BASE_URL points at.
 *
 * `managed: true` means a loopback URL - the PHP built-in server run by
 * drupal/.devtools - which `npm run dev` / `npm run start` may auto-start
 * when it is down. DDEV (*.ddev.site) and remote URLs may resolve to
 * loopback IP *addresses* but keep distinct *hostnames*, so they
 * correctly classify as external and are never started from here.
 */
/**
 * The .env values with an exported BASE_URL taking precedence, as it does
 * for Nuxt: nuxt.config.js loads .env through dotenv, which never
 * overrides a variable already set, not even an empty one. Reading .env
 * alone would check one backend while Nuxt builds against another, or
 * refuse to run at all when .env is absent.
 */
export function readEffectiveEnv(processEnv = process.env) {
  const env = readEnv()
  return processEnv.BASE_URL === undefined ? env : { ...env, BASE_URL: processEnv.BASE_URL }
}

export const EMPTY_BASE_URL =
  'BASE_URL is exported but empty, which hides the one in .env.\n' +
  'Run `unset BASE_URL`, or export the backend URL, then re-run.'

/**
 * readEffectiveEnv() for the commands: every one of them picks its backend
 * from this, so an empty export stops here. Left to run, it would read as
 * no backend at all, and `npm run reset` would skip its external-backend
 * guard and delete the local database.
 */
function commandEnv() {
  if (process.env.BASE_URL === '') {
    exitWithError(EMPTY_BASE_URL)
  }
  return readEffectiveEnv()
}

export function backendInfo(env = commandEnv()) {
  const url = env.BASE_URL
  if (!url) {
    return { managed: false, url: null, host: null, port: null }
  }

  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return { managed: false, url, host: null, port: null }
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  const loopback = ['localhost', '127.0.0.1', '::1'].includes(host)
  return {
    managed: loopback,
    ddev: host.endsWith('.ddev.site'),
    lando: host.endsWith('.lndo.site'),
    url,
    host,
    port: Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80),
  }
}

/**
 * Check whether a TCP host:port accepts connections.
 */
export function isPortOpen(host, port, timeoutMs = 1000) {
  return new Promise((resolve) => {
    const socket = new net.Socket()
    const finish = (result) => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
    socket.connect(port, host)
  })
}

/**
 * Poll a host:port until it accepts connections, or time out.
 */
export async function waitForPort(host, port, timeoutSeconds = 30) {
  const deadline = Date.now() + timeoutSeconds * 1000
  while (Date.now() < deadline) {
    if (await isPortOpen(host, port, 500)) return true
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  return false
}

/**
 * The ports the frontend may serve on. This starterkit has no OAuth
 * consumer, so nothing has to be registered against them - the range
 * just keeps the dev server's address predictable when 3000 is taken.
 */
export const FRONTEND_PORTS = Array.from({ length: 10 }, (_, index) => 3000 + index)

/**
 * The first of `ports` nothing is listening on, or null when they are
 * all taken. Checked in order, so a free 3000 always wins.
 */
export async function firstFreePort(host, ports = FRONTEND_PORTS) {
  for (const port of ports) {
    if (!(await isPortOpen(host, port, 500))) return port
  }
  return null
}

/**
 * Run a command to completion, inheriting stdio. Throws on failure.
 */
export function run(command, args, { cwd, allowFailure = false, env } = {}) {
  const result = spawnSync(command, args, {
    cwd,
    env: env ? { ...process.env, ...env } : undefined,
    stdio: 'inherit',
    shell: needsShell(command),
  })
  if (result.error) {
    throw new Error(`unable to run '${command}': ${result.error.message}`)
  }
  const status = result.status === null ? 1 : result.status
  if (status !== 0 && !allowFailure) {
    throw new Error(`command failed (${status}): ${command} ${args.join(' ')}`)
  }
  return status
}

/**
 * True when a command runs successfully (used for prerequisite checks).
 */
export function toolAvailable(command, args = ['-v']) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: needsShell(command),
  })
  return !result.error && result.status === 0
}

// Drupal 11's hard floor, and the version drupal/composer.json's
// config.platform resolves against, so the committed lock installs here.
export const MINIMUM_PHP = [8, 3]

/**
 * The version of the PHP on PATH, or null when it is absent or
 * unreadable - callers let composer report those rather than guessing.
 */
export function phpVersion() {
  const result = spawnSync('php', ['-r', 'echo PHP_VERSION;'], { encoding: 'utf8' })
  const version = (result.stdout || '').trim()
  return /^\d+\.\d+/.test(version) ? version : null
}

/**
 * True only for a version that can never run Drupal 11. An unreadable
 * version is not rejected here.
 */
export function phpBelowMinimum(version) {
  const match = String(version ?? '').match(/^(\d+)\.(\d+)/)
  if (!match) return false
  const [major, minor] = [Number(match[1]), Number(match[2])]
  return major < MINIMUM_PHP[0] || (major === MINIMUM_PHP[0] && minor < MINIMUM_PHP[1])
}

/**
 * True when mise is on PATH - gates mise-specific hints so people who
 * don't use it don't see irrelevant advice.
 */
export function miseAvailable() {
  return toolAvailable('mise')
}

/**
 * The day-to-day command list - shown after setup completes and
 * whenever a user needs reminding what's available. Every command here
 * is backend-aware (local .devtools, DDEV, remote) and safe to suggest
 * regardless of which one is in play.
 */
export function printCommands() {
  console.log('  Commands:')
  console.log('    npm run dev        Start the Nuxt frontend (auto-starts the local backend)')
  console.log('    npm run generate   Build full static output (nuxt/dist) - needs the backend up')
  console.log('    npm run login      One-time Drupal login link')
  console.log('    npm run stop       Stop the local backend')
  console.log('    npm run reset      Wipe the local database, start fresh')
  console.log('    npm run info       Backend URL, ports, credentials')
  if (miseAvailable()) {
    console.log('    mise install       Pin Node + PHP to the versions this repo uses')
  }
  console.log('')
}

/**
 * Run a command attached to this terminal (Ctrl-C reaches it) and
 * resolve with its exit code once it ends.
 */
export function foreground(command, args, { cwd, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd,
      env: env ? { ...process.env, ...env } : undefined,
      stdio: 'inherit',
      shell: needsShell(command),
    })
    const forward = (signal) => child.kill(signal)
    process.on('SIGINT', () => forward('SIGINT'))
    process.on('SIGTERM', () => forward('SIGTERM'))
    child.once('error', reject)
    child.once('close', (code) => resolve(code === null ? 1 : code))
  })
}

/**
 * Run a drupal/.devtools script. Those scripts resolve `web/`,
 * `vendor/` and `../.env` relative to their *working directory*, so they
 * must always be started from drupal/. Going through `php` (rather than
 * the shebang) also keeps them working on Windows.
 */
export function runDevtools(script, args = [], { env } = {}) {
  return run('php', [`.devtools/${script}`, ...args], { cwd: DRUPAL_DIR, env })
}

/**
 * Node >= 17 ships OpenSSL 3, which dropped the legacy MD4 hash Nuxt 2's
 * webpack 4 uses for build hashing - every npm command below runs
 * through here (build/dev/start/generate all end up in nuxt/), and
 * without this they fail with "error:0308010C:digital envelope
 * routines::unsupported" on any Node newer than this repo's pinned 16.x.
 * A no-op on Node 16, so this is safe regardless of which Node actually
 * ends up on PATH.
 */
function withLegacyOpenssl(env = {}) {
  // The flag itself doesn't exist before Node 17 (it's how 17+ opted back
  // into OpenSSL 1.1's behavior) - Node rejects unrecognized flags in
  // NODE_OPTIONS outright rather than ignoring them, so adding it
  // unconditionally breaks this repo's own pinned Node 16.
  const nodeMajor = Number(process.versions.node.split('.')[0])
  if (nodeMajor < 17) return env

  const existing = env.NODE_OPTIONS ?? process.env.NODE_OPTIONS ?? ''
  if (existing.includes('--openssl-legacy-provider')) return env
  return { ...env, NODE_OPTIONS: `${existing} --openssl-legacy-provider`.trim() }
}

export function runNpm(args, opts = {}) {
  return run(NPM, args, { ...opts, env: withLegacyOpenssl(opts.env) })
}

export function foregroundNpm(args, opts = {}) {
  return foreground(NPM, args, { ...opts, env: withLegacyOpenssl(opts.env) })
}

/**
 * The PID of this checkout's own .devtools server, or null.
 *
 * The same test as own_server_pid() in drupal/.devtools/helpers.php: the
 * process named in this checkout's pidfile, still running as `php -S`.
 * A listener on the port alone proves nothing - it can be another
 * checkout of this repo, or another project entirely. Nor does a running
 * server of ours, if it is bound to a port other than the one asked for.
 */
export function ownServerPid(port, pidFile = SERVER_PID_FILE) {
  let pid
  try {
    pid = Number(fs.readFileSync(pidFile, 'utf8').trim())
  } catch {
    return null
  }
  if (!Number.isInteger(pid) || pid <= 0) return null
  const result = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' })
  const command = (result.stdout || '').trim()
  const bound = command.match(/ -S \S*:(\d+)(?:\s|$)/)
  return command.includes('php') && bound && Number(bound[1]) === port ? pid : null
}

/**
 * Make sure a backend is available for the frontend to talk to:
 * start the .devtools PHP server when BASE_URL is loopback and down;
 * never start anything for DDEV/external backends.
 */
export async function ensureBackend() {
  const backend = backendInfo()

  if (!backend.url) {
    if (setupLockInfo()) {
      exitWithError(
        'Setup is still running in this checkout (a dev container runs it\n' +
          'automatically after create). Wait for it to finish, then re-run.'
      )
    }
    exitWithError('No BASE_URL in .env - run `npm run setup` first.')
  }

  if (!backend.managed) {
    console.log(`Backend (external): ${backend.url}`)
    console.log('Start it yourself if it is not already running.')
    console.log('')
    return backend
  }

  if (await isPortOpen(backend.host, backend.port)) {
    if (ownServerPid(backend.port) === null) {
      exitWithError(
        `Port ${backend.port} is in use, but not by this checkout's backend.\n\n` +
          '  Another project, or another copy of this one, is serving there, and\n' +
          '  the frontend would talk to the wrong site. Stop that server, or set\n' +
          '  WEBSERVER_PORT in .env to a free port and run `npm run devtools -- start`.'
      )
    }
    console.log(`Backend (running): ${backend.url}`)
    console.log('')
    return backend
  }

  console.log('Backend not running - starting it via drupal/.devtools...')
  console.log('')
  // The start script takes its port from WEBSERVER_PORT, which can differ
  // from the one BASE_URL names - and BASE_URL is the one Nuxt will use.
  runDevtools('start', [], { env: { WEBSERVER_PORT: String(backend.port) } })
  const up = await waitForPort(backend.host, backend.port, 30)
  if (!up) {
    console.error(`Backend did not come up at ${backend.url}`)
    console.error(`Log: ${path.relative(ROOT, SERVER_LOG_FILE)}`)
    process.exit(1)
  }

  console.log(`Backend (started): ${backend.url}`)
  console.log('')
  return backend
}

export function exitWithError(message) {
  console.error(`\n${message}\n`)
  process.exit(1)
}
