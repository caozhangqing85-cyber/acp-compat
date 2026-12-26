import { basename } from 'node:path'
import { capture } from './process.mjs'
import { relay } from './relay.mjs'

const versionPattern = /^(?:[a-z0-9_.-]+\s+)?v?(\d{1,6}\.\d{1,6}\.\d{1,6})(-[a-z0-9-]+(?:\.[a-z0-9-]+)*)?(?:\+[a-z0-9-]+(?:\.[a-z0-9-]+)*)?$/i

// Report prerelease status without retaining the identifier or build metadata.
export function versionOf(value) {
  const match = typeof value === 'string' && versionPattern.exec(value.trim())
  return match ? match[1] + (match[2] ? '-prerelease' : '') : null
}

export function identify(command, version) {
  const name = basename(command[0])
  if (name === 'kilo') return 'kilo'
  if (name === 'nikcli') return 'nikcli'
  if (name === 'opencode2') return 'opencode2'
  if (name === 'opencode') return version?.startsWith('2.') ? 'opencode2' : 'opencode'
  return 'unknown'
}

// Pinned to the public launch contract of Orca v1.4.323. Version alone cannot prove compatibility.
export function hostAssessment(profile, version, capabilities, session) {
  const [major, minor, patch] = version?.split('-')[0].split('.').map(Number) ?? []
  const atLeast = (m, p) => minor > m || (minor === m &&
    (patch > p || (patch === p && !version.includes('-'))))
  const gate = major === 1 ? profile !== 'opencode2' && atLeast(18, 31)
    : major === 2 ? atLeast(0, 14) : major === 0 ? false : null
  const native = ['opencode', 'opencode2', 'kilo'].includes(profile)
  const discovery = profile === 'kilo' ? 'native-kilo'
    : major === 2 ? (capabilities.delete ? 'session-delete-advertised' : 'chat-only')
      : major === 1 ? 'models-verbose-required' : 'unknown'
  let recommendation = 'unverified'
  if (profile === 'kilo') recommendation = 'native'
  else if (gate === false) recommendation = 'check-version'
  else if (native && gate) recommendation = 'native'
  else if (gate && session?.categories.model?.choices && !session.ambiguous.includes('model')) {
    recommendation = 'test-command-prefix'
  }
  return { reference: '1.4.323', profile, versionGate: profile === 'kilo' ? null : gate,
    discovery, recommendation, guiTested: false }
}

export function countCatalog(text) {
  const seen = new Set()
  let metadata = false
  let afterId = false
  // Only count catalog identifiers. A label or parsable variant block is optional.
  for (const line of text.split(/\r?\n/)) {
    if (metadata || (afterId && line.startsWith('{'))) {
      metadata = line.trimEnd() !== '}' && !(afterId && line.trimEnd() === '{}')
      afterId = false
      continue
    }
    const key = line.split(' — ', 1)[0].trim()
    afterId = !key.startsWith('{') && /^[^\s/]+\/\S+$/.test(key)
    if (afterId) seen.add(key)
  }
  return seen.size
}

export async function hostEntry(command, fixes, timeout) {
  if (command.length < 2) throw new Error('HOST_COMMAND')
  const last = command.at(-1)
  if (last === '--version') {
    const banner = (await capture(command)).trim()
    if (!versionOf(banner)) throw new Error('UNKNOWN_VERSION')
    // Keep any prerelease suffix. Never claim the bridge version as a vendor release.
    process.stdout.write(banner.split(/\s+/).at(-1).replace(/^v/i, '') + '\n')
  } else if (last === '--verbose' && command.at(-2) === 'models') {
    const catalog = await capture(command, {}, 16 * 1024 * 1024, 30000)
    if (!countCatalog(catalog)) throw new Error('CATALOG_UNAVAILABLE')
    process.stdout.write(catalog)
  } else if (last === 'acp' || command.at(-5) === 'acp' && command.at(-4) === '--port' &&
    command.at(-2) === '--hostname' && last === '127.0.0.1') {
    await relay(command, fixes, { timeout })
  } else throw new Error('HOST_COMMAND')
}
