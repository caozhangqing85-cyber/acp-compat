// Copied into the disposable host's PATH with a private Node shebang.
const fs = require('node:fs')
const path = require('node:path')
const root = path.dirname(__dirname)
const { env, fixes, ports } = JSON.parse(fs.readFileSync(path.join(root, 'agent.json'), 'utf8'))
const args = process.argv.slice(2)
if (args.length === 1 && args[0] === 'acp') {
  // Only use dedicated loopback ports granted by the outer sandbox. No other
  // process can take a pair twice, including a second chat during a restart.
  let index = 0
  while (index < ports.length) {
    try {
      fs.closeSync(fs.openSync(path.join(root, 'port-' + index), 'wx'))
      break
    } catch (error) {
      if (error.code !== 'EEXIST') process.exit(1)
      index += 2
    }
  }
  if (index >= ports.length) process.exit(1)
  env.ACP_COMPAT_STREAM_PORT = String(ports[index])
  args.push('--port', String(ports[index + 1]), '--hostname', '127.0.0.1')
} else if (!((args.length === 1 && args[0] === '--version') ||
  (args.length === 2 && args[0] === 'models' && args[1] === '--verbose'))) process.exit(2)
process.env = env
process.argv = [process.execPath, process.argv[1], 'orca', '--fix', fixes, '--', path.join(__dirname, 'engine'), ...args]
import('../src/cli.mjs')
