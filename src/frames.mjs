export class FrameError extends Error {
  constructor(code) {
    super(code);
    this.name = 'FrameError';
    this.code = code;
  }
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isRpc(message) {
  if (!isObject(message) || message.jsonrpc !== '2.0') return false;
  const { id, method, params, result, error } = message;
  if (id !== undefined && id !== null && typeof id !== 'string' && !Number.isFinite(id)) {
    return false;
  }
  if (method !== undefined) {
    return typeof method === 'string' && result === undefined && error === undefined &&
      (params === undefined || isObject(params) || Array.isArray(params));
  }
  if (id === undefined) return false;
  if (result !== undefined) return error === undefined;
  return isObject(error) && Number.isInteger(error.code) && typeof error.message === 'string';
}

const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function parseLine(bytes) {
  let raw;
  try {
    raw = decoder.decode(bytes);
  } catch {
    throw new FrameError('INVALID_UTF8');
  }
  if (raw.includes('\r')) throw new FrameError('INVALID_JSON');
  let message;
  try {
    message = JSON.parse(raw);
  } catch {
    throw new FrameError('INVALID_JSON');
  }
  if (!isRpc(message)) throw new FrameError('INVALID_RPC');
  return { message, raw };
}

// Limit each UTF-8 line independently of chunk boundaries, excluding LF or CRLF.
// At EOF, accept a final line without LF only if it parses as a complete message.
export async function* readFrames(readable, maxBytes = 8 * 1024 * 1024, recover = false) {
  function decode(bytes) {
    try { return parseLine(bytes) }
    catch (error) {
      if (!recover) throw error
      return { invalid: error.code }
    }
  }
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new FrameError('INVALID_LIMIT');
  let line = Buffer.alloc(0);
  let used = 0;
  try {
    for await (const part of readable) {
      const chunk = Buffer.isBuffer(part) ? part : Buffer.from(part);
      let start = 0;
      while (start < chunk.length) {
        const lf = chunk.indexOf(10, start);
        const end = lf < 0 ? chunk.length : lf;
        const size = used + (end - start);
        // One extra byte may be the CR of a CRLF split across two chunks.
        if (size > maxBytes + 1) throw new FrameError('FRAME_TOO_LARGE');
        if (size > line.length) {
          const capacity = Math.min(maxBytes + 1, Math.max(1024, size, line.length * 2));
          const next = Buffer.allocUnsafe(capacity);
          line.copy(next, 0, 0, used);
          line = next;
        }
        chunk.copy(line, used, start, end);
        used = size;
        const length = line[used - 1] === 13 ? used - 1 : used;
        if (length > maxBytes) throw new FrameError('FRAME_TOO_LARGE');
        if (lf < 0) break;
        yield decode(line.subarray(0, length));
        used = 0;
        start = lf + 1;
      }
    }
    if (used > maxBytes) throw new FrameError('FRAME_TOO_LARGE');
    if (used) yield decode(line.subarray(0, used));
  } catch (error) {
    if (error instanceof FrameError) throw error;
    throw new FrameError('READ_ERROR');
  }
}

// Pass the original, validated raw line from readFrames to avoid re-encoding a relay.
export async function writeFrame(writable, message, raw = undefined) {
  let line = raw;
  if (line === undefined) {
    if (!isRpc(message)) throw new FrameError('INVALID_RPC');
    try {
      line = JSON.stringify(message);
    } catch {
      throw new FrameError('INVALID_JSON');
    }
  }
  if (typeof line !== 'string' || !line || /[\r\n]/.test(line)) throw new FrameError('INVALID_JSON');
  if (writable.destroyed || writable.writableEnded) throw new FrameError('WRITE_ERROR');

  await new Promise((resolve, reject) => {
    function cleanup() {
      writable.off('error', fail);
      writable.off('close', fail);
      writable.off('drain', done);
    }
    function fail() {
      cleanup();
      reject(new FrameError('WRITE_ERROR'));
    }
    function done() {
      cleanup();
      resolve();
    }
    writable.once('error', fail);
    writable.once('close', fail);
    try {
      let blocked = false;
      blocked = !writable.write(line + '\n', (error) => {
        // Node reports the callback error before emitting the stream error.
        if (error) setImmediate(fail);
        else if (!blocked) done();
      });
      if (blocked) writable.once('drain', done);
    } catch {
      fail();
    }
  });
}
