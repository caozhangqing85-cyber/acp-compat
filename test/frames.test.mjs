import assert from 'node:assert/strict';
import { Readable, Writable } from 'node:stream';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { FrameError, readFrames, writeFrame } from '../src/frames.mjs';

const request = { jsonrpc: '2.0', id: 0, method: 'echo', params: { text: '海🌊' } };
const json = JSON.stringify(request);
const size = Buffer.byteLength(json);

async function collect(parts, limit) {
  const frames = [];
  for await (const frame of readFrames(Readable.from(parts), limit)) frames.push(frame);
  return frames;
}

function frameError(code) {
  return (error) => {
    assert.ok(error instanceof FrameError);
    assert.equal(error.code, code);
    assert.equal(error.message, code);
    assert.equal(error.cause, undefined);
    return true;
  };
}

test('preserves UTF-8, whitespace and extra fields through a byte-by-byte round trip', async () => {
  const raw = '  { "jsonrpc":"2.0", "id":9007199254740993, "method":"echo", "ext":"海🌊" } \t';
  const parts = Array.from(Buffer.from(raw + '\r\n'), (byte) => Buffer.from([byte]));
  const [frame] = await collect(parts);
  assert.deepEqual(frame, { raw, message: JSON.parse(raw) });
  let output = '';
  const sink = new Writable({ write(chunk, encoding, callback) { output += chunk; callback(); } });
  await writeFrame(sink, frame.message, frame.raw);
  await writeFrame(sink, request);
  assert.equal(output, raw + '\n' + json + '\n');
});

test('reads coalesced requests, notifications and responses, including an unterminated final line', async () => {
  const messages = [
    request,
    { jsonrpc: '2.0', method: 'notify', params: [], extra: true },
    { jsonrpc: '2.0', id: '', result: null },
    { jsonrpc: '2.0', id: 0, result: false },
    { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'parse', data: {} } },
  ];
  const lines = messages.map((item) => JSON.stringify(item));
  const result = await collect([Buffer.from(lines.join('\n'))]);
  assert.deepEqual(result, messages.map((message, index) => ({ message, raw: lines[index] })));
  assert.deepEqual(await collect([]), []);
  assert.deepEqual(await collect(['', json, '\n']), [{ message: request, raw: json }]);
});

test('limits individual frames in bytes and allows a split CRLF exactly at the limit', async () => {
  const many = Buffer.from((json + '\n').repeat(1024));
  assert.equal((await collect([many], size)).length, 1024);
  assert.deepEqual(await collect([json, '\r', '\n'], size), [{ message: request, raw: json }]);
  await assert.rejects(collect([json], size - 1), frameError('FRAME_TOO_LARGE'));
  await assert.rejects(collect([json, ' ', '\n'], size), frameError('FRAME_TOO_LARGE'));
  await assert.rejects(collect([json, '\r'], size), frameError('FRAME_TOO_LARGE'));
  await assert.rejects(collect([many], 1), frameError('FRAME_TOO_LARGE'));
  for (const limit of [0, -1, NaN, 2.7, Infinity]) {
    await assert.rejects(collect([], limit), frameError('INVALID_LIMIT'));
  }
});

test('resizes for fragmented long frames and rejects an oversized unfinished line immediately', async () => {
  const long = json + ' '.repeat(4200);
  const bytes = Buffer.from(long);
  const frames = await collect([bytes.subarray(0, 64), bytes.subarray(64, 4096), bytes.subarray(4096)]);
  assert.deepEqual(frames, [{ message: request, raw: long }]);
  async function* unfinished() {
    yield Buffer.from(json + 'X');
    assert.fail('reader asked for more data after the frame exceeded the limit');
  }
  await assert.rejects(readFrames(unfinished(), size).next(), frameError('FRAME_TOO_LARGE'));
});

test('rejects blank, malformed, truncated and invalid UTF-8 lines without quoting input', async () => {
  for (const bad of ['\n', ' \r\n', '{"detail":"private"', json + json, 'bad\n', ' \r' + json]) {
    await assert.rejects(collect([bad]), frameError('INVALID_JSON'));
  }
  await assert.rejects(collect([Buffer.from([0xc3]), Buffer.from([0x28, 10])]), frameError('INVALID_UTF8'));
  await assert.rejects(collect([Buffer.from([0xf0, 0x9f])]), frameError('INVALID_UTF8'));
});

test('rejects invalid envelopes and batches', async () => {
  for (const value of [
    null, true, 42, 'text', [request], {}, { ...request, jsonrpc: '1.0' },
    { ...request, id: {} }, { ...request, method: true }, { ...request, params: false },
    { ...request, result: 0 }, { jsonrpc: '2.0', result: 1 }, { jsonrpc: '2.0', id: 1 },
    { jsonrpc: '2.0', id: 1, result: 1, error: { code: -1, message: 'x' } },
    { jsonrpc: '2.0', id: null, error: { code: 'bad' } },
  ]) {
    await assert.rejects(collect([JSON.stringify(value) + '\n']), frameError('INVALID_RPC'));
  }
});

test('reports the preceding valid line before a parse failure and sanitizes source errors', async () => {
  const reader = readFrames(Readable.from([json + '\nbad\n']));
  assert.deepEqual((await reader.next()).value, { raw: json, message: request });
  await assert.rejects(reader.next(), frameError('INVALID_JSON'));
  async function* broken() {
    throw new Error('private transport detail');
  }
  await assert.rejects(readFrames(broken()).next(), frameError('READ_ERROR'));
});

test('waits for drain when blocked, then removes stream listeners', async () => {
  /** @type {() => void} */
  let release = () => { throw new Error('write has not started') };
  const sink = new Writable({
    highWaterMark: 1,
    write(chunk, encoding, callback) { release = callback; },
  });
  let finished = false;
  const writing = writeFrame(sink, request).then(() => { finished = true; });
  await tick();
  assert.equal(sink.writableNeedDrain, true);
  assert.equal(finished, false);
  release();
  await writing;
  assert.equal(sink.writableNeedDrain, false);
  for (const name of ['error', 'drain', 'close']) assert.equal(sink.listenerCount(name), 0);
});

test('reports failed, closed and destroyed outputs with a constant error', async () => {
  for (const highWaterMark of [1, 1024]) {
    const sink = new Writable({
      highWaterMark,
      write(chunk, encoding, callback) { callback(new Error('private destination detail')); },
    });
    await assert.rejects(writeFrame(sink, request), frameError('WRITE_ERROR'));
  }
  const closed = new Writable({ write() {} });
  const writing = writeFrame(closed, request);
  closed.destroy();
  await assert.rejects(writing, frameError('WRITE_ERROR'));
  await assert.rejects(writeFrame(closed, request), frameError('WRITE_ERROR'));
});

test('prevents raw line injection and sanitizes serialization failures', async () => {
  const sink = new Writable({ write() { assert.fail('unexpected write'); } });
  await assert.rejects(writeFrame(sink, request, json + '\n' + json), frameError('INVALID_JSON'));
  await assert.rejects(writeFrame(sink, { ...request, params: [1n] }), frameError('INVALID_JSON'));
  await assert.rejects(writeFrame(sink, {}), frameError('INVALID_RPC'));
});
