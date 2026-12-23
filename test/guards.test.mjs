/**
 * Tests for the guards in scripts/dev.mjs, setup.mjs and postinstall.mjs.
 *
 * This starterkit has no OAuth consumer, so the callback and client-id
 * guards that quickstart carries have nothing to assert here.
 *
 * Each guard exists because something shipped broken and surfaced far
 * from its cause, so they are exercised the way a user meets them: the
 * real script, in a child process, asserted on exit code and message.
 * The scripts resolve .env from their own directory, so every case runs
 * against a throwaway copy of scripts/.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, it } from 'node:test'

import { FRONTEND_PORTS } from '../scripts/lib.mjs'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let workspace
let emptyBin

before(() => {
  workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-guards-'))
  emptyBin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-empty-bin-'))
  fs.cpSync(path.join(REPO, 'scripts'), path.join(workspace, 'scripts'), { recursive: true })
})

after(() => {
  fs.rmSync(workspace, { recursive: true, force: true })
  fs.rmSync(emptyBin, { recursive: true, force: true })
})

/** Hold a TCP port so the guards see it as occupied. */
function occupy() {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }))
  })
}

/**
 * Hold one named port, or resolve null when something else already
 * holds it - either way the guard under test sees it as taken.
 */
function occupyPort(port) {
  return new Promise((resolve) => {
    const server = net.createServer()
    server.once('error', () => resolve(null))
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

/**
 * A stand-in for this checkout's own .devtools backend: a child process
 * whose command line reads `php -S` (the script is named php), recorded
 * in the workspace's pidfile the way .devtools/start records the real
 * one. ensureBackend accepts only that as "ours", so dev.mjs gets past it
 * and reaches its port handling, then fails trying to start Nuxt - there
 * is no nuxt/ in the throwaway workspace, which is what ends each run.
 */
async function stubBackend() {
  const free = await occupy()
  await new Promise((resolve) => free.server.close(resolve))
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-stub-php-'))
  const script = path.join(bin, 'php')
  fs.writeFileSync(
    script,
    [
      "const http = require('node:http')",
      'const server = http.createServer((request, response) => {',
      "  response.writeHead(302, { location: '/user/login' })",
      '  response.end()',
      '})',
      "server.listen(Number(process.argv[3].split(':')[1]), '127.0.0.1', () =>",
      '  console.log(server.address().port)',
      ')',
    ].join('\n')
  )
  const child = spawn(process.execPath, [script, '-S', `127.0.0.1:${free.port}`], {
    stdio: ['ignore', 'pipe', 'inherit'],
  })
  const runtime = path.join(workspace, 'drupal', '.data')
  fs.mkdirSync(runtime, { recursive: true })
  fs.writeFileSync(path.join(runtime, 'php-server.pid'), String(child.pid))
  return new Promise((resolve) => {
    child.stdout.once('data', (chunk) => {
      resolve({
        port: Number(String(chunk).trim()),
        server: {
          close() {
            child.kill()
            fs.rmSync(path.join(runtime, 'php-server.pid'), { force: true })
            fs.rmSync(bin, { recursive: true, force: true })
          },
        },
      })
    })
  })
}

function writeEnv(lines) {
  fs.writeFileSync(path.join(workspace, '.env'), `${lines.join('\n')}\n`)
}

/** Async so an in-process stub server can still answer the child. */
function run(script, { env = {}, stripPhp = false } = {}) {
  return new Promise((resolve) => {
    // PORT picks which branch of dev.mjs runs, and an exported BASE_URL
    // wins over the .env a case writes, so never inherit either.
    const childEnv = { ...process.env }
    delete childEnv.PORT
    delete childEnv.BASE_URL
    Object.assign(childEnv, env)
    if (stripPhp) {
      // An empty directory, not node's own: that one can hold a php too.
      // The child is started through the absolute process.execPath.
      childEnv.PATH = emptyBin
    }
    const child = spawn(process.execPath, [path.join(workspace, 'scripts', script)], {
      env: childEnv,
    })
    let output = ''
    child.stdout.on('data', (c) => {
      output += c
    })
    child.stderr.on('data', (c) => {
      output += c
    })
    child.on('close', (code) => resolve({ code, output }))
  })
}

describe('dev guards', () => {
  it('refuses to start when PORT names a port that is taken', async () => {
    const backend = await stubBackend()
    const frontend = await occupy()
    writeEnv([
      `BASE_URL=http://127.0.0.1:${backend.port}`,
      'OAUTH_CLIENT_ID=test-client',
      `OAUTH_CALLBACK=http://localhost:${frontend.port}/callback`,
    ])

    const { code, output } = await run('dev.mjs', { env: { PORT: String(frontend.port) } })
    backend.server.close()
    frontend.server.close()

    assert.equal(code, 1)
    assert.match(output, /already in use/)
    // The consequence is the point: a random port breaks the OAuth callback.
    assert.match(output, /random port/)
    // A named port is the user's decision, so the way out is theirs too.
    assert.match(output, /drop PORT/)
  })

  it('moves to the next free port when the default one is taken', async () => {
    // The whole 3000-3009 range has a registered OAuth callback, so a
    // busy 3000 is no reason to refuse to start. This holds the real
    // port 3000: a machine already using it satisfies the case anyway.
    const backend = await stubBackend()
    const held = await occupyPort(FRONTEND_PORTS[0])
    writeEnv([`BASE_URL=http://127.0.0.1:${backend.port}`, 'OAUTH_CLIENT_ID=test-client'])

    const { output } = await run('dev.mjs')
    if (held) held.close()
    backend.server.close()

    assert.match(output, /Port 3000 is in use - starting on 300[1-9] instead/)
    // It carried on, and starts Nuxt on the port it announced.
    assert.match(output, /Starting the Nuxt dev server -> http:\/\/localhost:300[1-9]/)
  })

  it('says so when every port in the range is taken', async () => {
    const backend = await stubBackend()
    const held = await Promise.all(FRONTEND_PORTS.map((port) => occupyPort(port)))
    writeEnv([`BASE_URL=http://127.0.0.1:${backend.port}`, 'OAUTH_CLIENT_ID=test-client'])

    const { code, output } = await run('dev.mjs')
    for (const server of held) if (server) server.close()
    backend.server.close()

    assert.equal(code, 1)
    assert.match(output, /Ports 3000-3009 are all in use/)
    assert.match(output, /random port/)
  })
})

describe('the backend guard', () => {
  it('never mistakes another listener on the backend port for its own server', async () => {
    // Another checkout of this repo, or another project entirely, on the
    // port BASE_URL names. Using it would point the frontend at the wrong
    // site, and starting over it would fail - so it says so instead.
    const other = await occupy()
    writeEnv([`BASE_URL=http://127.0.0.1:${other.port}`])

    const { code, output } = await run('dev.mjs')
    other.server.close()

    assert.equal(code, 1)
    assert.match(
      output,
      new RegExp(`Port ${other.port} is in use, but not by this checkout's backend`)
    )
    assert.match(output, /WEBSERVER_PORT/)
  })
})

describe('an exported BASE_URL', () => {
  it('refuses an empty one instead of checking a backend Nuxt will not use', async () => {
    const backend = await stubBackend()
    writeEnv([`BASE_URL=http://127.0.0.1:${backend.port}`])

    const { code, output } = await run('dev.mjs', { env: { BASE_URL: '' } })
    backend.server.close()

    assert.equal(code, 1)
    assert.match(output, /BASE_URL is exported but empty/)
  })

  it('decides what setup installs, before it replaces the local database', async () => {
    writeEnv(['BASE_URL=http://127.0.0.1:8888'])
    // npm succeeds and php records its calls, so setup runs to its end and
    // any provisioning would show.
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-setup-bin-'))
    const calls = path.join(bin, 'php-calls')
    fs.writeFileSync(path.join(bin, 'npm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'php'), `#!/bin/sh\necho "$@" >> '${calls}'\n`, {
      mode: 0o755,
    })
    fs.mkdirSync(path.join(workspace, 'nuxt'), { recursive: true })
    const PATH = `${bin}${path.delimiter}${process.env.PATH}`

    const external = await run('setup.mjs', { env: { BASE_URL: 'https://backend.example', PATH } })
    const empty = await run('setup.mjs', { env: { BASE_URL: '', PATH } })
    const provisioned = fs.existsSync(calls) && fs.readFileSync(calls, 'utf8')
    fs.rmSync(bin, { recursive: true, force: true })
    fs.rmSync(path.join(workspace, 'nuxt'), { recursive: true, force: true })

    assert.equal(external.code, 0)
    assert.match(external.output, /points at an external backend \(https:\/\/backend\.example\)/)
    assert.equal(empty.code, 1)
    assert.match(empty.output, /BASE_URL is exported but empty/)
    assert.doesNotMatch(String(provisioned), /\.devtools/)
  })

  it('does not take a saved DDEV URL as proof that the local backend is set up', async () => {
    writeEnv(['BASE_URL=http://quickstart-druxt-serverless.ddev.site'])

    const { code, output } = await run('postinstall.mjs', {
      env: { BASE_URL: 'http://127.0.0.1:8888', CI: '' },
      stripPhp: true,
    })

    assert.equal(code, 0)
    assert.doesNotMatch(output, /Already set up/)
    assert.match(output, /The backend needs PHP/)
  })

  for (const script of ['drush.mjs', 'login.mjs', 'reset.mjs']) {
    it(`refuses an empty one in ${script}, before it picks a backend`, async () => {
      // With an external backend in .env, reading the empty export as "no
      // backend" would send these to the local site - and reset would
      // delete its database.
      const database = path.join(workspace, 'keep.sqlite')
      fs.writeFileSync(database, 'data')
      writeEnv(['BASE_URL=https://backend.example', `DB_FILE=${database}`])

      const { code, output } = await run(script, { env: { BASE_URL: '' }, stripPhp: true })

      assert.equal(code, 1)
      assert.match(output, /BASE_URL is exported but empty/)
      assert.ok(fs.existsSync(database))
    })
  }

  it('does not take our server on one port for a listener on another', async () => {
    const backend = await stubBackend()
    const other = await occupy()
    writeEnv([`BASE_URL=http://127.0.0.1:${backend.port}`])

    const { code, output } = await run('dev.mjs', {
      env: { BASE_URL: `http://127.0.0.1:${other.port}` },
    })
    other.server.close()
    backend.server.close()

    assert.equal(code, 1)
    assert.match(
      output,
      new RegExp(`Port ${other.port} is in use, but not by this checkout's backend`)
    )
  })

  // Without an export, .env can still hold two ports: a start with one
  // exported saves BASE_URL there and leaves WEBSERVER_PORT alone.
  for (const source of ['exported', 'saved in .env']) {
    it(`starts the backend on the port a BASE_URL ${source} names, not on WEBSERVER_PORT`, async () => {
      const exported = source === 'exported'
      const { server, port } = await occupy()
      await new Promise((resolve) => server.close(resolve))
      writeEnv([`BASE_URL=http://127.0.0.1:${exported ? 8888 : port}`, 'WEBSERVER_PORT=8888'])

      // A php that reports the port it was given and fails, so the run ends
      // there instead of waiting for a server.
      const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-port-php-'))
      fs.writeFileSync(path.join(bin, 'php'), '#!/bin/sh\necho "port:$WEBSERVER_PORT"\nexit 1\n', {
        mode: 0o755,
      })
      fs.mkdirSync(path.join(workspace, 'drupal'), { recursive: true })

      const { code, output } = await run('dev.mjs', {
        env: {
          ...(exported && { BASE_URL: `http://127.0.0.1:${port}` }),
          PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        },
      })
      fs.rmSync(bin, { recursive: true, force: true })

      assert.notEqual(code, 0)
      assert.match(output, new RegExp(`port:${port}\\b`))
    })
  }
})

describe('reset', () => {
  it('resolves a relative DB_FILE from drupal/, as provision does', async () => {
    const database = path.join(workspace, 'drupal', '.data', 'relative.sqlite')
    fs.mkdirSync(path.dirname(database), { recursive: true })
    fs.writeFileSync(database, '')
    writeEnv(['BASE_URL=http://127.0.0.1:8888', 'DB_FILE=.data/relative.sqlite'])
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-reset-php-'))
    fs.writeFileSync(path.join(bin, 'php'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const { code } = await run('reset.mjs', {
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    })
    fs.rmSync(bin, { recursive: true, force: true })

    assert.equal(code, 0)
    assert.equal(fs.existsSync(database), false)
  })

  it('deletes the database provision installed, not the one DB_FILE names now', async () => {
    const installed = path.join(workspace, "it's installed.sqlite")
    const other = path.join(workspace, 'other.sqlite')
    fs.writeFileSync(installed, '')
    fs.writeFileSync(other, '')
    const site = path.join(workspace, 'drupal/web/sites/default')
    fs.mkdirSync(site, { recursive: true })
    // As .devtools/provision writes it, through var_export().
    fs.writeFileSync(
      path.join(site, 'settings.local.php'),
      `<?php\n  'database' => '${installed.replace("'", "\\'")}',\n`
    )
    writeEnv(['BASE_URL=http://127.0.0.1:8888', `DB_FILE=${other}`])
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-reset-php-'))
    fs.writeFileSync(path.join(bin, 'php'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })

    const { code } = await run('reset.mjs', {
      env: { PATH: `${bin}${path.delimiter}${process.env.PATH}` },
    })
    fs.rmSync(bin, { recursive: true, force: true })
    fs.rmSync(path.join(workspace, 'drupal/web'), { recursive: true, force: true })

    assert.equal(code, 0)
    assert.equal(fs.existsSync(installed), false)
    assert.ok(fs.existsSync(other))
  })
})

describe('the project guard', () => {
  const cases = [
    ['lndo.site', '.lando.yml'],
    ['ddev.site', '.ddev/config.yaml'],
  ]
  for (const [domain, file] of cases) {
    for (const script of ['drush.mjs', 'login.mjs']) {
      it(`refuses another ${domain} project, or an unreadable name, in ${script}`, async () => {
        const config = path.join(workspace, 'drupal', file)
        fs.mkdirSync(path.dirname(config), { recursive: true })
        writeEnv([`BASE_URL=http://other.${domain}`])

        fs.writeFileSync(config, 'name: mine # project\n')
        const other = await run(script, { stripPhp: true })
        assert.equal(other.code, 1)
        assert.match(other.output, /names a different/)

        fs.writeFileSync(config, 'recipe: drupal11\n')
        const unreadable = await run(script, { stripPhp: true })
        assert.equal(unreadable.code, 1)
        assert.match(unreadable.output, /Unable to read the/)

        fs.rmSync(config)
      })
    }
  }
})

describe('the Windows guard', () => {
  it('names the routes that work instead of failing part way through', async () => {
    writeEnv([])
    // process.platform is read-only, so a shim sets it before the script
    // is imported - the guard is what is under test, not the platform.
    fs.writeFileSync(
      path.join(workspace, 'scripts/windows-shim.mjs'),
      [
        "Object.defineProperty(process, 'platform', { value: 'win32' })",
        "const { runSetup } = await import('./setup.mjs')",
        'try {',
        '  await runSetup({ splash: false })',
        '} catch (error) {',
        '  console.error(error.message)',
        '  process.exit(1)',
        '}',
      ].join('\n')
    )

    const { code, output } = await run('windows-shim.mjs')
    assert.equal(code, 1)
    assert.match(output, /not supported on Windows directly/)
    assert.match(output, /Dev container/)
    assert.match(output, /WSL2/)
  })
})

describe('postinstall', () => {
  it('never fails npm install when the backend cannot be set up', async () => {
    writeEnv([])
    const { code, output } = await run('postinstall.mjs', {
      env: { CI: '' },
      stripPhp: true,
    })
    // Exiting non-zero here would fail `npm install` itself, and the root
    // package installed fine - the rest is what `npm run setup` is for.
    assert.equal(code, 0, output)
    assert.match(output, /backend needs PHP|Next steps/)
  })

  it('never fails npm install when the only PHP is below the minimum', async () => {
    writeEnv([])
    // php and composer both answer, so the missing-tool guard does not
    // apply. The version has to stop the setup here, because the
    // preflight's process.exit would skip postinstall's catch and take
    // `npm install` down with it.
    const shim = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-old-php-'))
    fs.writeFileSync(path.join(shim, 'php'), '#!/bin/sh\necho 8.2.29\n', { mode: 0o755 })
    fs.writeFileSync(path.join(shim, 'composer'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const { code, output } = await run('postinstall.mjs', {
      env: { CI: '', PATH: [shim, path.dirname(process.execPath)].join(path.delimiter) },
    })
    fs.rmSync(shim, { recursive: true, force: true })
    assert.equal(code, 0, output)
    assert.match(output, /backend needs PHP 8\.3\+/)
    assert.match(output, /8\.2\.29/)
  })
})
