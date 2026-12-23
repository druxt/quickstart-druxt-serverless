/**
 * Tests for the repository's own configuration.
 *
 * These are small, but each one pins a config value that broke something
 * in a way no other test could catch: a container that will not build,
 * or a merge commit that fails lint on the default branch.
 */

import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { after, before, describe, it } from 'node:test'

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** devcontainer.json is JSONC, so comments have to go before parsing. */
function readJsonc(file) {
  const raw = fs.readFileSync(path.join(REPO, file), 'utf8')
  return JSON.parse(raw.replace(/^\s*\/\/.*$/gm, ''))
}

describe('devcontainer', () => {
  const config = readJsonc('.devcontainer/devcontainer.json')
  const features = config.features || {}

  it('installs mise without asking for the latest release of the repo', () => {
    // The mise feature resolves "latest" across every release in
    // jdx/mise, which now includes a separate vfox-* line. It picked
    // vfox-v2026.8.15, found no mise binary, and every build failed.
    assert.equal(
      features['ghcr.io/devcontainers-extra/features/mise:1'],
      undefined,
      'the mise feature has no tag filter - use gh-release directly'
    )
  })

  it('filters mise release tags to mise itself', () => {
    const release = features['ghcr.io/devcontainers-extra/features/gh-release:1']
    assert.ok(release, 'mise is installed through gh-release')
    assert.equal(release.repo, 'jdx/mise')
    assert.equal(release.binaryNames, 'mise')

    const pattern = new RegExp(release.releaseTagRegex)
    assert.ok(pattern.test('v2026.8.10'), 'accepts a mise release')
    assert.ok(!pattern.test('vfox-v2026.8.15'), 'rejects a vfox release')
    assert.ok(!pattern.test('vfox-v2026.9.0'), 'rejects any vfox release')
  })

  it('picks exactly one asset from a mise release', () => {
    // mise publishes the same build four ways, and the resolver refuses
    // to choose between them: "Too many matches found".
    const release = features['ghcr.io/devcontainers-extra/features/gh-release:1']
    const published = [
      'mise-v2026.8.10-linux-x64',
      'mise-v2026.8.10-linux-x64.tar.gz',
      'mise-v2026.8.10-linux-x64.tar.xz',
      'mise-v2026.8.10-linux-x64.tar.zst',
    ]
    const pattern = new RegExp(release.assetRegex)
    const matched = published.filter((asset) => pattern.test(asset))
    assert.deepEqual(matched, ['mise-v2026.8.10-linux-x64.tar.gz'])
  })

  it('pins the backend port so the forwarded port matches', () => {
    // .devtools/start otherwise takes the first free port from 8888 up,
    // and a container that picked 8889 would forward the wrong one.
    assert.equal(config.containerEnv.WEBSERVER_PORT, '8888')
    assert.ok(config.forwardPorts.includes(8888))
  })
})

/** Run a script from a throwaway copy of .devcontainer/ in `workspace`. */
function runScript(workspace, script) {
  return new Promise((resolve) => {
    const child = spawn('bash', [path.join(workspace, '.devcontainer', script)], {
      cwd: workspace,
    })
    let output = ''
    child.stdout.on('data', (chunk) => {
      output += chunk
    })
    child.stderr.on('data', (chunk) => {
      output += chunk
    })
    child.on('close', (code) => resolve({ code, output }))
  })
}

describe('the welcome guide', () => {
  let workspace

  before(() => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'druxt-welcome-'))
    fs.cpSync(path.join(REPO, '.devcontainer'), path.join(workspace, '.devcontainer'), {
      recursive: true,
    })
  })

  after(() => {
    fs.rmSync(workspace, { recursive: true, force: true })
  })

  const writeEnv = (lines) =>
    fs.writeFileSync(path.join(workspace, '.env'), `${lines.join('\n')}\n`)

  it('says setup did not finish when there is no BASE_URL', async () => {
    // A failed post-create still ends with npm install succeeding, so the
    // guide is printed either way - it must not claim a running backend.
    fs.rmSync(path.join(workspace, '.env'), { force: true })
    const { output } = await runScript(workspace, 'welcome.sh')
    assert.match(output, /Welcome to the Druxt serverless starterkit/)
    assert.match(output, /Backend: not set up - setup did not finish\. Run: npm run setup/)
  })

  it('says the backend is running only when it answers', async () => {
    const server = http.createServer((request, response) => response.end('ok'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}`
    writeEnv([`BASE_URL=${url}`])
    const { output } = await runScript(workspace, 'welcome.sh')
    server.close()
    assert.match(output, new RegExp(`Backend: running at ${url}`))
  })

  it('reads a BASE_URL with a carriage return and trailing spaces', async () => {
    const server = http.createServer((request, response) => response.end('ok'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.address().port}`
    writeEnv([`BASE_URL="${url}"  \r`])
    const { output } = await runScript(workspace, 'welcome.sh')
    server.close()
    assert.match(output, new RegExp(`Backend: running at ${url}\n`))
  })

  it('says the backend is not answering when nothing listens', async () => {
    // Take a free port, then let it go: nothing is listening there.
    const probe = net.createServer()
    await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${probe.address().port}`
    await new Promise((resolve) => probe.close(resolve))
    writeEnv([`BASE_URL=${url}`])
    const { output } = await runScript(workspace, 'welcome.sh')
    assert.match(output, new RegExp(`Backend: not answering at ${url}`))
    assert.match(output, /npm run devtools -- start/)
  })

  it('never fails the container start when the backend does not start', async () => {
    // postStartCommand failing blocks the container from opening, which is
    // a worse place to debug a slow backend than a terminal inside it.
    const drupal = path.join(workspace, 'drupal')
    fs.mkdirSync(path.join(drupal, 'web', 'sites', 'default'), { recursive: true })
    fs.writeFileSync(path.join(drupal, 'web', 'sites', 'default', 'settings.local.php'), '')
    fs.mkdirSync(path.join(drupal, '.devtools'), { recursive: true })
    fs.writeFileSync(path.join(drupal, '.devtools', 'start'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    })
    const { code, output } = await runScript(workspace, 'post-start.sh')
    assert.equal(code, 0, output)
    assert.match(output, /did not start\. Run: npm run devtools -- start/)
  })

  it('leaves an external backend alone, and restarts the local one', async () => {
    // After local provisioning, BASE_URL can be pointed at another backend.
    // Starting the local one would write its URL back over that choice.
    const marker = path.join(workspace, 'started')
    fs.writeFileSync(
      path.join(workspace, 'drupal', '.devtools', 'start'),
      `#!/bin/sh\ntouch '${marker}'\n`,
      { mode: 0o755 }
    )
    writeEnv(['BASE_URL=https://cms.example.com'])
    const external = await runScript(workspace, 'post-start.sh')
    assert.equal(external.code, 0, external.output)
    assert.equal(fs.existsSync(marker), false, 'the local backend was started')
    assert.match(external.output, /external backend at https:\/\/cms\.example\.com/)

    writeEnv(['BASE_URL=http://127.0.0.1:8888'])
    await runScript(workspace, 'post-start.sh')
    assert.equal(fs.existsSync(marker), true, 'the local backend was not started')
  })
})

describe('semantic pull requests', () => {
  it('validates the title, which is what squash-merge keeps', () => {
    const raw = fs.readFileSync(path.join(REPO, '.github/semantic.yml'), 'utf8')
    // Deliberately not a YAML parser: the root package has no
    // dependencies, and this file is two lines of config.
    const enabled = /^\s*titleOnly:\s*true\s*$/m.test(raw)
    assert.ok(
      enabled,
      'without titleOnly the app passes on conventional commits alone, and a ' +
        'prose title still becomes the merge commit subject'
    )
  })
})
