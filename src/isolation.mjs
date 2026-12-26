import { statSync } from 'node:fs'
import { access, constants, mkdir, mkdtemp, realpath, rm, stat } from 'node:fs/promises'
import { delimiter, dirname, join, resolve, win32 } from 'node:path'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'

// Windows commonly exports Path rather than PATH. Resolve exactly the native
// binary we can spawn, without a shell or an implicit current-directory search.
export function windowsExecutable(name, env = process.env, cwd = process.cwd(), inspect = statSync) {
  if (!name || /[\x00-\x1f"]|[. ]$/.test(name) || name.replace(/^[a-z]:[\\/]/i, '').includes(':')) return
  const ext = win32.extname(name)
  if (ext && ext.toLowerCase() !== '.exe') return
  const binary = ext ? name : name + '.exe'
  let dirs
  if (/[\\/]/.test(name)) dirs = [win32.resolve(cwd)]
  else {
    const key = Object.keys(env).sort().find(key => key.toUpperCase() === 'PATH')
    if (!key) return
    dirs = (env[key] ?? '').split(';').filter(Boolean)
  }
  for (const dir of dirs) {
    const folder = dir.replace(/^"(.+)"$/, '$1')
    if (!win32.isAbsolute(folder)) continue
    const file = win32.resolve(folder, binary)
    try {
      if (inspect(file, { throwIfNoEntry: false })?.isFile()) return file
    } catch { /* Ignore inaccessible PATH entries. */ }
  }
}

export async function executable(name) {
  if (!name) return
  if (process.platform === 'win32') return windowsExecutable(name)
  const dirs = name.includes('/') ? ['.'] : (process.env.PATH || '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    const file = resolve(dir, name)
    try {
      await access(file, constants.X_OK)
      if ((await stat(file)).isFile()) return file
    } catch { /* Keep searching PATH. */ }
  }
}

export const sandbox = '/usr/bin/sandbox-exec'

export async function sandboxAvailable() {
  return process.platform === 'darwin' && Boolean(await executable(sandbox))
}

// Only diagnostic jobs use this environment. Real relay invocations inherit the caller's env.
export function isolatedEnv(root) {
  const env = {
    HOME: root, TMPDIR: root, TMP: root, TEMP: root,
    XDG_DATA_HOME: join(root, 'data'), XDG_CONFIG_HOME: join(root, 'config'),
    XDG_CACHE_HOME: join(root, 'cache'), XDG_STATE_HOME: join(root, 'state'),
    PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',
    LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8', NO_PROXY: '127.0.0.1,localhost',
    DO_NOT_TRACK: '1', KILO_TELEMETRY_LEVEL: 'off', KILO_AUTH_CONTENT: '{}', NIKCLI_SKIP_PLUGIN_INSTALL: '1',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null'
  }
  if (process.platform === 'win32') {
    const system = process.env.SystemRoot || 'C:\\Windows'
    Object.assign(env, {
      USERPROFILE: root, APPDATA: join(root, 'roaming'), LOCALAPPDATA: join(root, 'local'),
      SystemRoot: system, PATH: [dirname(process.execPath), join(system, 'System32'), system].join(';'),
      PATHEXT: '.EXE', GIT_CONFIG_GLOBAL: 'NUL'
    })
  }
  for (const prefix of ['OPENCODE', 'NIKCLI', 'KILO']) {
    env[prefix + '_TEST_HOME'] = root
    for (const flag of ['AUTOUPDATE', 'MODELS_FETCH', 'NPM_INSTALL', 'DEFAULT_PLUGINS', 'EXTERNAL_SKILLS',
      'CLAUDE_CODE', 'LSP_DOWNLOAD', 'ANALYTICS', 'MODS', 'PROJECT_CONFIG']) {
      env[prefix + '_DISABLE_' + flag] = '1'
    }
  }
  return env
}

export async function withScratch(job) {
  const parent = process.platform === 'darwin' ? '/private/tmp' : tmpdir()
  let root
  try { root = await mkdtemp(join(await realpath(parent), 'acp-compat-')) }
  catch { throw new Error('TEMP_UNAVAILABLE') }
  const controller = new AbortController()
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP']
  const stop = () => controller.abort()
  for (const signal of signals) process.on(signal, stop)
  try {
    const cwd = join(root, 'work')
    const env = isolatedEnv(root)
    try {
      await mkdir(cwd, { mode: 0o700 })
      if (process.platform === 'win32') {
        await mkdir(env.APPDATA)
        await mkdir(env.LOCALAPPDATA)
      }
    } catch { throw new Error('TEMP_UNAVAILABLE') }
    const result = await job({ root, cwd, env, signal: controller.signal })
    if (controller.signal.aborted) throw new Error('INTERRUPTED')
    return result
  } finally {
    for (const signal of signals) process.off(signal, stop)
    await rm(root, { recursive: true, force: true, maxRetries: 3 })
  }
}

// A best-effort guard for trusted CLI programs, not a way to run untrusted code.
// Never interpolate user-supplied paths into a Seatbelt policy.
export async function restricted(command, root, { ports = [], loopback = false } = {}) {
  if (!await sandboxAvailable()) throw new Error('SANDBOX_UNAVAILABLE')
  const file = await executable(command[0])
  if (!file) throw new Error('AGENT_NOT_FOUND')
  if (ports.some(port => !Number.isInteger(port) || port < 1 || port > 65535)) throw new Error('INVALID_PORT')
  const policy = [
    '(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)',
    '(deny file-read* (subpath "/Users") (subpath "/Volumes") (subpath "/private/tmp") (subpath "/private/var/folders"))',
    '(allow file-read* file-write* (subpath (param "WORK_ROOT")))',
    '(allow file-read* (literal (param "AGENT_BIN")) (literal (param "AGENT_LINK")))',
    '(allow file-write* (literal "/dev/null"))',
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.trustd.agent") (global-name "com.apple.security.agent"))',
    '(allow network-bind network-inbound (local ip "localhost:*"))'
  ]
  for (const port of loopback ? ['*'] : ports) policy.push('(allow network-outbound (remote ip "localhost:' + port + '"))')
  // Interpreters may stat the executable's ancestors while resolving a shebang.
  const metadata = []
  const parents = new Set(['/private/tmp'])
  for (const location of [file, await realpath(file)]) {
    for (let dir = dirname(location); dir !== '/'; dir = dirname(dir)) parents.add(dir)
  }
  for (const dir of parents) {
    const key = 'PARENT_' + metadata.length
    metadata.push('-D', key + '=' + dir)
    policy.push('(allow file-read-metadata (literal (param "' + key + '")))')
  }
  return [sandbox, ...metadata, '-D', 'WORK_ROOT=' + await realpath(root), '-D', 'AGENT_BIN=' + await realpath(file),
    '-D', 'AGENT_LINK=' + file, '-p', policy.join('\n'), file, ...command.slice(1)]
}

// The three v1-family CLIs start their own HTTP server and accept an explicit port.
// If another process wins the bind race the sandbox still denies fallback destinations.
export async function unusedPort() {
  const socket = createServer()
  await new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.listen(0, '127.0.0.1', () => resolve(undefined))
  })
  const address = socket.address()
  if (!address || typeof address === 'string') throw new Error('BIND_FAILED')
  const { port } = address
  await new Promise(resolve => socket.close(resolve))
  return port
}
