// Optional macOS desktop lab. Inputs are supplied by the operator, never installed.
// Every run creates its own runtime, native helpers, application data and Git repo.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { chmod, copyFile, cp, lstat, mkdir, readFile, readlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isolatedEnv, restricted, unusedPort, withScratch } from '../src/isolation.mjs'
import { capture, deadline } from '../src/process.mjs'
import { verifiedCopy } from './engine.mjs'
import { labFixes } from './suite.mjs'
import { configure, sample } from './mock.mjs'

const enginePins = {
  opencode: [182133568, 'caf965f08f58574a79a9b5b579856d1cf443e8ed55d310e3529ddd5ae8cf5698'],
  nikcli: [254085408, 'd31668b695d8959bfc8d231db4804130c9eaa30024d384c816d6dd1e66e11302']
}

async function put(file, data, mode = 0o600) {
  await writeFile(file, typeof data === 'string' ? data : JSON.stringify(data), { mode, flag: 'wx' })
}

// A development Electron instance looks for the process helper inside the
// application directory. Extract the original JS unchanged. Absent unpacked
// files were omitted by the distributor and stay absent.
async function unpack(resources, application, archive) {
  const bytes = await readFile(archive)
  const start = bytes.readUInt32LE(4) + 8
  const header = JSON.parse(bytes.toString('utf8', 16, 16 + bytes.readUInt32LE(12)))
  async function visit(node, path) {
    const dest = join(application, path)
    if (node.files) {
      await mkdir(dest, { recursive: true })
      for (const [name, entry] of Object.entries(node.files)) {
        assert(name && !['.', '..'].includes(name) && !name.includes('/'))
        await visit(entry, join(path, name))
      }
      return
    }
    const offset = start + Number(node.offset)
    const data = node.unpacked
      ? await readFile(join(resources, 'app.asar.unpacked', path)).catch(error => {
          if (error.code !== 'ENOENT') throw error
        })
      : bytes.subarray(offset, offset + node.size)
    if (!data) return
    assert.equal(createHash('sha256').update(data).digest('hex'), node.integrity.hash)
    await writeFile(dest, data, { mode: 0o600, flag: 'wx' })
  }
  await visit(header, '')
}

// A signed run has no fallback to the development Electron executable. Pin
// the signing identity and the CodeDirectory of this exact arm64 distribution.
const requirement = 'identifier "com.stablyai.orca" and anchor apple generic and ' +
  'certificate leaf[subject.OU] = "6CX3WHS9HZ" and cdhash H"2b789487c905078ddeb7f73cbf8b20303ff3a6e4"'

async function checkSignature(path, opts) {
  await capture(['/usr/bin/codesign', '--verify', '--strict', '--deep', '-R=' + requirement, path],
    opts, 65536, 30000).catch(() => { throw new Error('INPUT_MISMATCH') })
}

async function driver(opts, source) {
  const { root } = opts
  const tgz = join(root, 'driver.tgz')
  await verifiedCopy(source, tgz, 3275857, '278b23535e0c0047aba3e773dc6733320afcc029d045664ee56b6e0d272ec743')
  await capture(await restricted(['/usr/bin/tar', '-xzf', tgz, '-C', root], root), opts, 65536, 30000)
  const { _electron } = await import(pathToFileURL(join(root, 'package/index.mjs')).href)
  return _electron
}

export async function signedRuntime(opts, bundle, playwright) {
  const source = resolve(bundle)
  const copy = join(opts.root, 'Orca.app')
  await checkSignature(source, opts)
  await capture(['/usr/bin/ditto', source, copy], opts, 65536, 60000)
  await checkSignature(copy, opts)
  const application = join(copy, 'Contents/Resources/app.asar')
  await verifiedCopy(application, join(opts.root, 'bundle.asar'), 31055654,
    '8a8242bdc6833470dce1c49b17ddb0048a3e6dc18f751ec4554f28ecef74f50a')
  return { driver: await driver(opts, playwright), application, packaged: true,
    checkSignature: () => checkSignature(copy, opts) }
}

export async function runtime(opts, inputs) {
  const { root } = opts
  const [bundle, electron, playwright] = inputs
  const resources = join(bundle, 'Contents/Resources')
  const zip = join(root, 'runtime.zip')
  const archive = join(root, 'bundle.asar')
  await verifiedCopy(electron, zip, 120954392, 'dc75a922132e76691ab5fbbbd35c57faf0f584752ceb047cdb1cd207b3711eec')
  await verifiedCopy(join(resources, 'app.asar'), archive, 31055654,
    '8a8242bdc6833470dce1c49b17ddb0048a3e6dc18f751ec4554f28ecef74f50a')
  await capture(await restricted(['/usr/bin/unzip', '-q', zip, '-d', root], root), opts, 65536, 30000)
  const target = join(root, 'Electron.app/Contents/Resources')
  for (const entry of ['bin', 'node_modules', 'runtime', 'ripgrep']) {
    await cp(join(resources, entry), join(target, entry), { recursive: true, verbatimSymlinks: true })
  }
  const application = join(target, 'app')
  await unpack(resources, application, archive)
  const tools = join(application, 'native/provider-exec/.build/darwin-arm64')
  await mkdir(tools, { recursive: true })
  const helper = join(tools, 'orca-provider-exec')
  await verifiedCopy(join(bundle, 'Contents/MacOS/orca-provider-exec'), helper, 88544,
    '990b4ec392094bfc4242a6849a026f561be13cf85e8918424090e1671e2d3254')
  await chmod(helper, 0o700)
  const query = join(root, 'Electron.app/Contents/MacOS/orca-process-query')
  await verifiedCopy(join(bundle, 'Contents/MacOS/orca-process-query'), query, 53504,
    'd72c5716f28b29327a7da7f9822bd421fe4ae8e24dec5e665dfce891a695d026')
  await chmod(query, 0o700)
  return { driver: await driver(opts, playwright), application, packaged: false }
}

export async function prepare(opts, profile, binary, provider, setup = configure) {
  const { root, cwd } = opts
  const dir = join(root, 'profile')
  const home = join(dir, 'home')
  const bin = join(root, 'commands')
  const agentHome = join(root, 'agent')
  const tmp = join(root, 'tmp')
  for (const path of [join(home, 'Library/Application Support'), agentHome, tmp, bin]) {
    await mkdir(path, { recursive: true, mode: 0o700 })
  }
  const env = { ...isolatedEnv(home), PATH: bin + ':/usr/bin:/bin:/usr/sbin:/sbin', SHELL: '/bin/sh',
    // Chromium on macOS uses a separate override for its singleton socket.
    TMPDIR: tmp, MAC_CHROMIUM_TMPDIR: tmp, USERPROFILE: home, CFFIXED_USER_HOME: home, ZDOTDIR: home,
    USER: 'tester', LOGNAME: 'tester',
    ORCA_E2E_HOME_DIR: home, ORCA_E2E_USER_DATA_DIR: dir, ORCA_USER_DATA_PATH: dir, ORCA_E2E_HEADLESS: '1',
    ORCA_DISABLE_MACOS_LOGIN_SHELL: '1', ORCA_BACKGROUND_LAUNCH: '1', ORCA_E2E_RUNTIME_WS_PORT: '0',
    ORCA_DISABLE_BUN_AOT_RUNTIME: '1', ORCA_DISABLE_GPU: '1', ORCA_DISABLE_REPO_REF_MAINTENANCE: '1',
    ORCA_DISABLE_CODEX_TRUST_RPC: '1', ORCA_TELEMETRY_DISABLED: '1', ORCA_DIAGNOSTICS_DISABLED: '1',
    NODE_ENV: 'development', GIT_TERMINAL_PROMPT: '0', CI: '1' }
  const git = async args => capture(['/usr/bin/git', ...args], { env, cwd })
  await git(['init', '--template=', '-b', 'main'])
  const file = join(cwd, 'sample.txt')
  await put(file, sample)
  await git(['add', 'sample.txt'])
  await git(['-c', 'user.name=Lab', '-c', 'user.email=lab@invalid', 'commit', '-m', 'Create a disposable test file'])
  const ports = new Set([provider.port])
  while (ports.size < 13) ports.add(await unusedPort())
  const agentEnv = { ...isolatedEnv(agentHome), PATH: env.PATH }
  setup(agentEnv, provider.url)
  for (const prefix of ['OPENCODE', 'NIKCLI', 'KILO']) {
    const key = prefix + '_CONFIG_CONTENT'
    const config = JSON.parse(agentEnv[key])
    config.agent = { ...config.agent, title: { disable: true }, summary: { disable: true } }
    agentEnv[key] = JSON.stringify(config)
  }
  const [size, hash] = enginePins[profile]
  await verifiedCopy(binary, join(bin, 'engine'), size, hash)
  await chmod(join(bin, 'engine'), 0o700)
  await copyFile(process.execPath, join(bin, 'node'))
  await chmod(join(bin, 'node'), 0o700)
  await cp(fileURLToPath(new URL('../src', import.meta.url)), join(root, 'src'), { recursive: true,
    filter: path => path.endsWith('/src') || path.endsWith('.mjs') })
  const command = join(bin, 'opencode')
  const fixes = labFixes(profile).join(',')
  await put(join(root, 'agent.json'), { env: agentEnv, fixes, ports: [...ports].slice(1) })
  const shim = await readFile(new URL('./desktop-command.cjs', import.meta.url), 'utf8')
  await put(command, '#!' + bin + '/node\n' + shim, 0o700)
  await put(join(dir, 'orca-data.json'), initialProfile(command))
  await put(join(dir, 'macos-press-and-hold-default.json'), { version: 1, decision: 'kept-user-preference',
    domain: null, decidedAt: '2026-01-01T00:00:00.000Z' })
  return { env, home, dir, command, file, ports }
}

function initialProfile(command) {
  const settings = {
    telemetry: { optedIn: false, installId: '00000000-0000-4000-8000-000000000000', existedBeforeTelemetryRelease: false },
    sidebarSectionsIntro: 'dismissed', agentPermissionDefault: 'ask', agentPermissionOverrides: { opencode: 'ask' },
    nativeChatPermissionMode: 'ask', agentDefaultSurface: 'chat', defaultTuiAgent: 'opencode',
    agentCmdOverrides: { opencode: command }, agentStatusHooksEnabled: false, agentWorkspaceTrustEnabled: false,
    nativeChatInheritShellEnvironment: false, automaticUpdateMode: 'off', automaticUpdates: false,
    agentCliUpdateMode: 'off', checkAgentCliUpdates: false, pluginSystemEnabled: false, pluginSystemDefaultedOn: true,
    antigravityServerAutoUpdateEnabled: false, nativeChatResumeWorkOnRestart: false,
    nativeChatAutoContinueAfterUsageLimit: false, nativeChatAutoContinueAfterUsageLimitDefaultedOn: true,
    botsEnabled: false, uiLanguage: 'en', nativeChatLinkPreviews: false,
    notifications: { enabled: false, agentTaskComplete: false, agentNeedsInput: false, terminalBell: false,
      suppressWhenFocused: true, customSoundId: 'none', customSoundPath: null, customSoundVolume: 0,
      mutedNotificationSourceIds: [], notifyHiddenWorkspaces: false, dockUnreadBadge: false }
  }
  return { settings, onboarding: { flowVersion: 4, closedAt: 1, outcome: 'completed', lastCompletedStep: 5 },
    ui: { notificationPermissionRequested: true, contextualToursAutoEligible: false, worktreeCardsIntroNoticeSeen: true,
      projectOrderManualDefaultNoticeDismissed: true, browserImportHintHidden: true,
      usagePercentageDisplayChangeNoticeDismissed: true, statusBarCompactChangeNoticeSeen: true,
      codexTerminalServerIsolationNoticeSeen: true, featureTipsSeenIds: ['chat-ui-here', 'chat-ui-here-rollout-v1',
        'chat-ui-here-v2', 'bots-teammate', 'voice-dictation', 'orca-cli', 'cmd-j-palette', 'agent-session-search'] } }
}

async function launcher(opts, ports, packaged) {
  const { root } = opts
  assert(/^\/private\/tmp\/acp-compat-[A-Za-z0-9]{6}$/.test(root))
  const profile = [
    '(version 1)', '(allow default)', '(deny network*)', '(deny file-write*)',
    ...['/Users', '/Volumes', '/private/tmp', '/private/var/tmp', '/private/var/folders', '/Applications',
      '/usr/local', '/opt/homebrew/bin'].map(p => '(deny file-read* (subpath "' + p + '"))'),
    '(allow file-read* file-write* (subpath (param "ROOT")))',
    '(deny signal) (allow signal (target self) (target children) (target same-sandbox))',
    ...['Orca.app', 'commands', 'src', 'agent.json', 'launch', 'policy.sb'].map(name =>
      '(deny file-write* (subpath "' + root + '/' + name + '"))'),
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty"))',
    '(deny process-exec (literal "/usr/bin/defaults") (literal "/usr/bin/open") (literal "/bin/launchctl")',
    '  (literal "/usr/bin/osascript") (literal "/usr/bin/security") (subpath "/Applications")',
    '  (subpath "/Users") (subpath "/usr/local") (subpath "/opt/homebrew"))',
    '(deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.security.agent")',
    '  (global-name "com.apple.trustd.agent"))',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow network* (subpath (param "ROOT")))',
    ...[...ports].map(port => '(allow network-outbound (remote ip "localhost:' + port + '"))')
  ]
  // Chromium resolves the Darwin temporary directories at startup. Permit
  // metadata on their exact ancestors, without granting access to contents.
  const metadata = new Set(['/private/tmp', '/private/var/folders'])
  for (const name of ['DARWIN_USER_CACHE_DIR', 'DARWIN_USER_TEMP_DIR', 'DARWIN_USER_DIR']) {
    const dir = (await capture(['/usr/bin/getconf', name], opts)).trim().replace(/^\/var\//, '/private/var/')
    assert(/^\/private\/var\/folders\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+\/[TC0]\/?$/.test(dir))
    const parts = dir.split('/').filter(Boolean)
    for (let i = 4; i <= parts.length; i++) metadata.add('/' + parts.slice(0, i).join('/'))
  }
  for (const path of metadata) profile.push('(allow file-read-metadata (literal "' + path + '"))')
  await put(join(root, 'policy.sb'), profile.join('\n'))
  const entry = join(root, 'launch')
  const program = join(root, packaged ? 'Orca.app/Contents/MacOS/Orca' : 'Electron.app/Contents/MacOS/Electron')
  await put(entry, '#!/bin/sh\nexec /usr/bin/sandbox-exec -D ROOT=' + root + ' -f ' + root +
    '/policy.sb ' + program + ' "$@"\n', 0o700)
  return { executablePath: entry, program }
}

// Test the boundary from the running main process before adding any project.
// Both negative controls are disposable. No personal path or service is probed.
async function verifyBoundary(app, ports) {
  return withScratch(async ({ cwd }) => {
    const file = join(cwd, 'outside.txt')
    await put(file, 'outside')
    const server = createServer(socket => socket.destroy())
    try {
      server.listen(0, '127.0.0.1')
      await once(server, 'listening')
      const address = server.address()
      assert(address && typeof address === 'object' && !ports.has(address.port))
      const result = await app.evaluate(async ({ BrowserWindow }, { file, port }) => {
        const fs = process.getBuiltinModule('node:fs')
        const net = process.getBuiltinModule('node:net')
        const denied = error => ['EPERM', 'EACCES'].includes(error?.code)
        function blocked(job) {
          try { job(); return false } catch (error) { return denied(error) }
        }
        const read = blocked(() => fs.readFileSync(file))
        const write = blocked(() => fs.appendFileSync(file, '.'))
        const network = await new Promise(resolve => {
          const probe = net.createConnection(port, '127.0.0.1')
          const done = ok => { probe.destroy(); resolve(ok) }
          probe.setTimeout(1500, () => done(false))
          probe.once('connect', () => done(false))
          probe.once('error', error => done(denied(error)))
        })
        const windows = BrowserWindow.getAllWindows()
        return { read, write, network, hidden: windows.length > 0 && windows.every(win => !win.isVisible()) }
      }, { file, port: address.port })
      assert.deepEqual(result, { read: true, write: true, network: true, hidden: true })
    } finally { server.close() }
  })
}

export async function closeDesktop(app) {
  const child = app.process()
  const exited = () => child.exitCode !== null || child.signalCode !== null
  const closed = exited() ? Promise.resolve() : once(child, 'exit')
  try {
    await deadline(Promise.all([app.close(), closed]), 8000)
    if (child.signalCode || child.exitCode !== 0) throw new Error('DESKTOP_SHUTDOWN')
  } catch {
    // Use the handle returned by this launch only. A forced close fails
    // the run even when cleanup succeeds.
    for (const signal of ['SIGTERM', 'SIGKILL']) {
      if (exited()) break
      child.kill(signal)
      await deadline(closed, 1500).catch(() => {})
    }
    throw new Error('DESKTOP_SHUTDOWN')
  }
}

export async function withDesktop(opts, host, runtime, run) {
  runtime.launcher ??= await launcher(opts, host.ports, runtime.packaged)
  const { executablePath, program } = runtime.launcher
  assert.equal(executablePath, join(opts.root, 'launch'))
  const env = { ...host.env, NODE_ENV: runtime.packaged ? 'production' : 'development' }
  // The parent and all descendants are under the dedicated Seatbelt policy.
  // Chromium's nested macOS sandbox cannot be installed inside that policy.
  const app = await runtime.driver.launch({ executablePath, cwd: opts.root, env, timeout: 30000,
    args: ['--no-sandbox', '--user-data-dir=' + host.dir, '--password-store=basic', '--use-mock-keychain',
      '--disable-gpu', '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows', '--no-first-run', '--disable-background-networking',
      '--no-proxy-server', '--mute-audio', ...(runtime.packaged ? [] : [runtime.application]),
      '-ApplePersistenceIgnoreState', 'YES'] })
  let closing
  const close = () => (closing ??= closeDesktop(app))
  const stop = () => { void close().catch(() => {}) }
  opts.signal.addEventListener('abort', stop, { once: true })
  try {
    if (opts.signal.aborted) throw new Error('INTERRUPTED')
    const check = await app.evaluate(({ app }) => ({
      home: app.getPath('home'), data: app.getPath('userData'), version: app.getVersion(),
      program: process.execPath, pid: process.pid, packaged: app.isPackaged, application: app.getAppPath(),
      electron: process.versions.electron, locked: app.hasSingleInstanceLock()
    }))
    assert.equal(check.pid, app.process().pid)
    assert.equal(check.home, host.home)
    assert.equal(check.data, host.dir)
    assert.equal(check.program, program)
    assert.equal(check.version, '1.4.321')
    assert.equal(check.application, runtime.application)
    assert.equal(check.packaged, runtime.packaged)
    assert.equal(check.electron, '45.6.1')
    if (runtime.packaged) {
      assert.equal(check.locked, true)
      const lock = await readlink(join(host.dir, 'SingletonLock'))
      assert(lock.endsWith('-' + check.pid))
      const socket = await readlink(join(host.dir, 'SingletonSocket'))
      assert(socket === resolve(socket) && socket.startsWith(join(opts.root, 'tmp') + '/'))
      assert((await lstat(socket)).isSocket())
    }
    const page = await app.firstWindow({ timeout: 30000 })
    await page.waitForLoadState('domcontentloaded')
    await verifyBoundary(app, host.ports)
    page.setDefaultTimeout(15000)
    const result = await run(page, check)
    assert(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().every(win => !win.isVisible())))
    return result
  } finally {
    opts.signal.removeEventListener('abort', stop)
    await close()
    if (runtime.packaged) await runtime.checkSignature()
  }
}
