import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { createConnection } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { unusedPort } from './isolation.mjs'

const run = promisify(execFile)
const host = '127.0.0.1'
export const unavailable = () => new Error('CONTROL_UNAVAILABLE')

// The server may fall back to another port if the selected one is taken.
// Authenticate only on a connected socket whose *other end* belongs to this child.
async function checkOwner(pid, port, socket) {
  if (!Number.isSafeInteger(pid) || pid <= 0 || socket.destroyed) throw unavailable()
  const { stdout } = await run('/usr/sbin/lsof',
    ['-nP', '-a', '-p', String(pid), '-iTCP:' + port, '-sTCP:ESTABLISHED', '-Fpn'],
    { timeout: 1000, maxBuffer: 32768, env: { LC_ALL: 'C', PATH: '/usr/bin:/bin:/usr/sbin:/sbin' } })
  const lines = stdout.split('\n')
  if (socket.destroyed || lines[0] !== 'p' + pid ||
    !lines.includes('n' + host + ':' + port + '->' + host + ':' + socket.localPort)) throw unavailable()
}

export async function privateApi(command, env) {
  const index = command.lastIndexOf('acp')
  const tail = command.slice(index + 1)
  if (process.platform !== 'darwin' || index < 1 ||
    (tail.length && (tail.length !== 4 || tail[0] !== '--port' || !/^[1-9]\d{0,4}$/.test(tail[1]) ||
      Number(tail[1]) > 65535 || tail[2] !== '--hostname' || tail[3] !== host))) throw unavailable()
  const port = tail.length ? Number(tail[1]) : await unusedPort()
  const password = randomBytes(32).toString('hex')
  const auth = 'Basic ' + Buffer.from('nikcli:' + password).toString('base64')
  const sockets = new Set()
  let closed = false

  async function exchange(pid, path, reply, allow) {
    if (closed || sockets.size >= 24) throw unavailable()
    const socket = createConnection({ port, host })
    sockets.add(socket)
    socket.on('error', () => {})
    const timeout = setTimeout(() => socket.destroy(unavailable()), 2000)
    try {
      await once(socket, 'connect')
      // TCP connect can finish before a busy server accepts the connection.
      // Hold this exact socket without sending bytes until its owner is visible.
      for (let pause = 20; ; pause *= 2) {
        try {
          await checkOwner(pid, port, socket)
          break
        } catch {
          if (closed || socket.destroyed || pause > 160) throw unavailable()
          await delay(pause)
        }
      }
      const headers = path === '/permission' ? {} : { authorization: auth }
      const body = reply && JSON.stringify({ reply: reply === 'once' && allow() ? 'once' : 'reject' })
      if (body) headers['content-type'] = 'application/json'
      const req = request({ host, port, path, method: body ? 'POST' : 'GET',
        headers, createConnection: () => socket })
      const response = once(req, 'response')
      req.end(body)
      const [res] = await response
      if (path === '/permission') {
        if (res.statusCode !== 401) throw unavailable()
        return
      }
      if (res.statusCode !== 200 || !/^application\/json\b/i.test(res.headers['content-type'] ?? '')) {
        throw unavailable()
      }
      const chunks = []
      let bytes = 0
      for await (const chunk of res) {
        bytes += chunk.length
        if (bytes > 2 * 1024 * 1024) throw unavailable()
        chunks.push(chunk)
      }
      return JSON.parse(Buffer.concat(chunks).toString('utf8'))
    } catch {
      throw unavailable()
    } finally {
      clearTimeout(timeout)
      sockets.delete(socket)
      socket.destroy()
    }
  }

  return {
    command: tail.length ? command : [...command, '--port', String(port), '--hostname', host],
    env: { ...env, NIKCLI_SERVER_PASSWORD: password, NIKCLI_SERVER_USERNAME: 'nikcli', NIKCLI_TERMINAL: '1' },
    exchange, close() {
      closed = true
      for (const socket of sockets) socket.destroy(unavailable())
    }
  }
}
