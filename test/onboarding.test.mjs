import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { withScratch } from '../src/isolation.mjs'

const root = new URL('../', import.meta.url)
const read = name => readFile(new URL(name, root), 'utf8')
const shellBlocks = text => Array.from(text.matchAll(/^```sh\n([\s\S]*?)^```/gm), m => m[1].trim())

test('both quick starts reproduce the printed results from a fresh folder', () =>
  withScratch(async ({ cwd, env }) => {
    const dir = join(cwd, '首次使用 sample')
    await mkdir(dir)
    for (const name of ['package.json', 'bin', 'src', 'fixtures']) {
      await cp(new URL(name, root), join(dir, name), { recursive: true })
    }
    // Use known arguments, never execute arbitrary shell code from Markdown.
    const run = (...args) => {
      const result = spawnSync(process.execPath, ['bin/acp-compat', ...args], {
        cwd: dir, env: { ...env, PATH: cwd }, encoding: 'utf8', timeout: 10000
      })
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stderr)
      return result.stdout.trim()
    }
    const version = run('--version')
    const check = run('check')
    assert.match(check, /^acp-compat check PASS · 自检通过/)
    assert.match(check, /MCP PASS/)
    assert.match(check, /SSE samples PASS/)
    assert.match(check, /SSE auto OFF/)
    const demo = run('demo', '--mcp')
    assert.equal(demo.split('\n').length, 4)
    for (const file of ['README.md', 'README.zh-CN.md']) {
      const text = await read(file)
      assert.ok(text.includes('acp-compat-' + version + '.tgz'), file)
      assert.ok(text.includes('```text\n' + demo + '\n```'), file)
      assert.ok(text.includes(check.split('\n')[0]), file)
      assert.ok(text.includes('SSE auto OFF'), file)
      assert.deepEqual(shellBlocks(text).slice(0, 6), [
        'node -v', 'node bin/acp-compat --version', 'node bin/acp-compat check', 'node bin/acp-compat demo --mcp',
        'node bin/acp-compat doctor --json -- opencode acp',
        'mkdir -p "./example-project"\nnode bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp'
      ], file)
    }
    // A file stands in for PATH lookup. Neither command should launch it.
    await writeFile(join(cwd, 'opencode'), '', { mode: 0o700 })
    const info = JSON.parse(run('doctor', '--json', '--', 'opencode', 'acp'))
    assert.equal(info.agentFound, true)
    assert.equal(info.agentStarted, false)
    await mkdir(join(dir, 'example-project'))
    const config = run('config', '--client', 'codex', '--cwd', './example-project', '--', 'opencode', 'acp')
    assert.match(config, /^\[mcp_servers\.acp_compat\]/)
    assert.ok(config.includes('example-project'))
  }))

test('both client guides give the same temporary setup commands', async () => {
  const commands = file => read(file).then(shellBlocks)
  const guide = await commands('docs/mcp.md')
  const localized = await commands('docs/mcp.zh-CN.md')
  for (const example of [
    'node bin/acp-compat check --client codex --exercise',
    'node bin/acp-compat check -- opencode acp',
    'node bin/acp-compat config --client codex --cwd "./example-project" --permission ask-tools --allow-command "node verify.mjs" -- opencode acp'
  ]) {
    assert.ok(guide.includes(example), example)
    assert.ok(localized.includes(example), example)
  }
  const sample = blocks => blocks.filter(block => block.includes(' --sample >'))
  assert.deepEqual(sample(guide), sample(localized))
  for (const name of ['claude', 'codex', 'zcode']) {
    const ref = '"$' + name + '_demo/'
    const block = sample(guide).find(line => line.includes('config --client ' + name + ' --cwd ' + ref + 'work" --sample >'))
    // Codex refuses to install its helper binaries under the system temp folder.
    const suffix = name === 'codex' ? ' "$HOME/acp-compat-codex.XXXXXXXX"' : ''
    assert.ok(block?.startsWith(name + '_demo=$(mktemp -d' + suffix + ') &&\n'), name)
    assert.ok(block.includes('> ' + ref), name)
    assert.ok(block.includes('(cd ' + ref + 'work" && '), name)
  }
})
