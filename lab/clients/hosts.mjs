import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { capture } from '../../src/process.mjs'
import { restricted, withScratch } from '../../src/isolation.mjs'

export const versions = {
  claude: '2.1.347', codex: '0.180.0-alpha.5.1', zcode: '0.18.4', opencode: '1.19.6'
}

function location(key, fallback) {
  const variable = 'ACP_LAB_' + key
  const value = process.env[variable] ?? fallback
  if (!isAbsolute(value) || /[\r\n\x00]/.test(value)) {
    throw Object.assign(new Error('INVALID_PATH'), { variable })
  }
  return value
}

// ZCode can run with the same Node that launched this lab, even without a second app installed.
const bundledNode = '/Applications/ChatGPT.app/Contents/Resources/node'
const resolveProgram = {
  claude: () => [location('CLAUDE', '/opt/homebrew/bin/claude')],
  codex: () => [location('CODEX', '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')],
  zcode: () => [location('ZCODE_NODE', existsSync(bundledNode) ? bundledNode : process.execPath),
    join(location('ZCODE_RESOURCES', '/Applications/ZCode.app/Contents/Resources'), 'glm', 'zcode.cjs')],
  opencode: () => [location('OPENCODE', '/opt/homebrew/bin/opencode')]
}

// Each lab verifies its selected programs first. Keep exactly the paths it checked.
const programs = {}
export let opencode

export function directory(dir) {
  mkdirSync(dir, { mode: 0o700, recursive: true })
  return dir
}

function write(file, value) {
  writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600, flag: 'wx' })
}

export async function verify(id) {
  const command = resolveProgram[id]()
  await withScratch(async ({ root, cwd, env, signal }) => {
    const cmd = await restricted([...command, '--version'], root)
    Object.assign(env, {
      CODEX_HOME: cwd, CLAUDE_CONFIG_DIR: cwd, CLAUDE_CODE_TMPDIR: root,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1'
    })
    const text = await capture(cmd, { cwd, env, signal }, 32768, 9000)
    if (!text.trim().split(/\s+/).includes(versions[id])) throw new Error('VERSION_MISMATCH')
  })
  programs[id] = command
  if (id === 'opencode') opencode = command[0]
}

const tools = ['acp_prompt', 'acp_close']
const mcpNames = tools.map(name => 'mcp__acp_compat__' + name)

function claude({ root, env, url, snippet, cfg, prompt, scenario }) {
  Object.assign(env, {
    CLAUDE_CONFIG_DIR: directory(join(root, 'cc')), CLAUDE_CODE_TMPDIR: directory(join(root, 'ct')),
    ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: 'local-disabled',
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1',
    DISABLE_TELEMETRY: '1', DISABLE_ERROR_REPORTING: '1', ENABLE_TOOL_SEARCH: 'false'
  })
  const config = join(root, 'server.json')
  const settings = JSON.parse(snippet)
  settings.mcpServers.acp_compat.env = cfg
  write(config, settings)
  return [...programs.claude, '--bare', '-p', '--no-session-persistence', '--output-format', 'json',
    '--strict-mcp-config', '--mcp-config', config, '--permission-mode', 'dontAsk',
    ...(scenario === 'no-grant' ? [] : ['--allowedTools', ...mcpNames]), '--tools', ...mcpNames, '--model', 'sonnet', '--', prompt]
}

function codex({ root, cwd, env, url, snippet, cfg, prompt, scenario }) {
  env.CODEX_HOME = directory(join(root, 'cx'))
  write(join(env.CODEX_HOME, 'config.toml'), [
    'model_provider = "looptest"', 'model = "gpt-5.4"', 'approval_policy = "never"',
    'sandbox_mode = "read-only"', 'web_search = "disabled"',
    '[model_providers.looptest]', 'name = "Loopback"', 'base_url = "' + url + '/v1"',
    'wire_api = "responses"', 'supports_websockets = false', 'request_max_retries = 0', 'stream_max_retries = 0',
    snippet.trim(), 'required = true',
    ...(scenario === 'no-grant' ? [] : tools).map(name => '[mcp_servers.acp_compat.tools.' + name + ']\napproval_mode = "approve"'),
    '[mcp_servers.acp_compat.env]',
    ...Object.entries(cfg).map(([name, value]) => name + ' = ' + JSON.stringify(value)),
    '[projects.' + JSON.stringify(cwd) + ']', 'trust_level = "trusted"',
    '[analytics]', 'enabled = false', '[features]', 'tool_search = false'
  ].join('\n') + '\n')
  return [...programs.codex, 'exec', '--skip-git-repo-check', '--ephemeral', '--no-read-memories',
    '--no-subagents', '--web-search', 'disabled', '--sandbox', 'read-only', '--json', prompt]
}

function zcode({ root, cwd, url, snippet, cfg, prompt, scenario }) {
  const z = directory(join(root, '.zcode', 'cli'))
  const v2 = directory(join(root, '.zcode', 'v2'))
  const settings = JSON.parse(snippet)
  settings.mcp.servers.acp_compat.env = cfg
  write(join(z, 'config.json'), {
    features: { subagent: false, memory: false, skill: false },
    permission: { disallowedTools: ['Bash', 'Write', 'Edit', 'WebFetch', 'Read', 'Agent'] },
    plugins: { enabled: false },
    hooks: {
      enabled: scenario !== 'no-grant',
      events: { PreToolUse: mcpNames.map(matcher => ({
        matcher, hooks: [{ type: 'process', command: process.execPath, args: [join(root, 'policy.mjs')], timeoutMs: 3500 }]
      })) }
    },
    mcp: settings.mcp
  })
  write(join(v2, 'provider_config.json'), {
    schemaVersion: 1, config: {
      providerConfigRules: { providerRules: [{
        providerId: 'example', providerName: 'Example API', config: {
          group: 'standard-personal', access: { type: 'api-key', apiKey: 'local-disabled' },
          api: { type: 'openai-chat-completions', baseUrl: url + '/v1' }, personalModelIds: ['example-model']
        }
      }] },
      modelConfigRules: { providerModelRules: [], manualProviderModelRules: [] },
      defaultModelSelection: { providerId: 'example', modelId: 'example-model' }
    }
  })
  // Keep all generated state under HOME. Neither file in the installation is modified.
  directory(join(root, 'glm', 'provider'))
  const [node, script] = programs.zcode
  const resources = dirname(dirname(script))
  copyFileSync(script, join(root, 'glm', 'zcode.cjs'))
  copyFileSync(join(resources, 'config', 'provider', 'zcode-builtin.json'), join(root, 'glm', 'provider', 'zcode-builtin.json'))
  return [node, join(root, 'glm', 'zcode.cjs'), '--no-color', '--json', '--toolsearch-mode', 'off',
    '--mode', 'build', '--cwd', cwd, '-p', prompt]
}

export const callers = { claude, codex, zcode }

export function finalText(id, output) {
  try {
    if (id === 'codex') {
      const replies = output.trim().split('\n').map(line => JSON.parse(line))
        .filter(e => e.type === 'item.completed' && e.item?.type === 'agent_message')
      return replies.length === 1 ? replies[0].item.text : null
    }
    const value = JSON.parse(output)
    if (id === 'claude') return value.type === 'result' && !value.is_error ? value.result : null
    return value.response
  } catch { return null }
}
