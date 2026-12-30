// AI-engineering tests: streaming RAG (SSE), citation verification, answer
// caching and per-user isolation, run against a deterministic mock Ollama.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-ai-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_MODEL = 'test-llm';
delete process.env.OLLAMA_EMBED_MODEL;

const PASSWORD = 'a-very-secure-password';
let generateCalls = 0;
let mockReply = 'Chlorophyll captures light energy [source:1]. Invented claim without citation. Bad ref [source:9].';

const mockOllama = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    if (req.url !== '/api/generate') { res.writeHead(404); return res.end('{}'); }
    generateCalls += 1;
    const words = mockReply.split(/(?<=\s)/);
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    words.forEach(word => res.write(`${JSON.stringify({ response: word, done: false })}\n`));
    res.end(`${JSON.stringify({ response: '', done: true })}\n`);
  });
});
const app = require('../server.js');
let server;
let origin;
const ready = new Promise(resolve => {
  mockOllama.listen(0, '127.0.0.1', () => {
    process.env.OLLAMA_URL = `http://127.0.0.1:${mockOllama.address().port}`;
    server = app.listen(0, () => {
      origin = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

async function call(url, options = {}, cookie = '') {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers.Origin = origin; headers['Sec-Fetch-Site'] = 'same-origin'; headers['Content-Type'] = 'application/json';
  }
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${origin}${url}`, { ...options, headers });
  const text = await response.text();
  return { response, text, body: text && text.startsWith('{') ? JSON.parse(text) : null, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
}

function parseSse(text) {
  return text.trim().split('\n\n').map(block => {
    const event = /^event: (.+)$/m.exec(block)?.[1];
    const data = /^data: (.+)$/m.exec(block)?.[1];
    return { event, data: JSON.parse(data) };
  });
}

async function setup(username, chapters) {
  const reg = await call('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password: PASSWORD }) });
  const cookie = reg.cookie;
  await call('/api/books', { method: 'PUT', body: JSON.stringify({ title: `${username} book`, format: 'txt', chapters }) }, cookie);
  const { documents } = (await call('/api/documents', {}, cookie)).body;
  return { cookie, documentId: documents[0].id };
}

test.before(() => ready);

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  await new Promise(resolve => mockOllama.close(resolve));
  app.locals.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

const CHAPTERS = [{ title: 'Biology', text: 'Chlorophyll captures light energy during photosynthesis in green leaves. Water is split to release oxygen.' }];

test('streaming RAG emits sources, tokens, and a citation-verified final answer', async () => {
  const { cookie, documentId } = await setup('stream-user', CHAPTERS);
  mockReply = 'Chlorophyll captures light energy [source:1]. Invented claim without citation. Bad ref [source:9].';
  const result = await call('/api/rag/stream', { method: 'POST', body: JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] }) }, cookie);
  assert.equal(result.response.status, 200);
  assert.match(result.response.headers.get('content-type'), /text\/event-stream/);
  const events = parseSse(result.text);
  assert.equal(events[0].event, 'sources');
  assert.ok(events[0].data.sources.length >= 1);
  assert.ok(events.filter(e => e.event === 'token').length > 1, 'tokens must stream incrementally');
  const done = events.at(-1);
  assert.equal(done.event, 'done');
  assert.equal(done.data.status, 'answered');
  assert.equal(done.data.answer, 'Chlorophyll captures light energy [source:1].');
  assert.equal(done.data.citations.length, 1);
  assert.ok(done.data.trace.uncitedClaimCount >= 1);
  assert.doesNotMatch(done.data.answer, /Invented|source:9/);
});

test('answers without valid citations are abstained, never shipped as fact', async () => {
  const { cookie, documentId } = await setup('abstain-user', CHAPTERS);
  mockReply = 'Photosynthesis happens on the moon [source:7].';
  const result = await call('/api/rag/stream', { method: 'POST', body: JSON.stringify({ question: 'moon photosynthesis', documentIds: [documentId] }) }, cookie);
  const done = parseSse(result.text).at(-1);
  assert.equal(done.data.status, 'abstained');
  assert.deepEqual(done.data.citations, []);
});

test('identical questions are served from the per-user cache without calling the model again', async () => {
  const { cookie, documentId } = await setup('cache-user', CHAPTERS);
  mockReply = 'Chlorophyll captures light energy [source:1].';
  const body = JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] });
  const before = generateCalls;
  const first = parseSse((await call('/api/rag/stream', { method: 'POST', body }, cookie)).text).at(-1);
  const second = parseSse((await call('/api/rag/stream', { method: 'POST', body }, cookie)).text).at(-1);
  assert.equal(first.data.cached, false);
  assert.equal(second.data.cached, true);
  assert.equal(generateCalls - before, 1, 'the model must be called exactly once');
  assert.equal(second.data.answer, first.data.answer);
});

test('the cache never leaks answers across accounts', async () => {
  const owner = await setup('owner-user', CHAPTERS);
  const other = await setup('other-user', [{ title: 'Other', text: 'In this private solar manual, chlorophyll captures light energy from the sun in panel research.' }]);
  mockReply = 'Chlorophyll captures light energy [source:1].';
  const body = (documentId) => JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] });
  await call('/api/rag/stream', { method: 'POST', body: body(owner.documentId) }, owner.cookie);
  const calls = generateCalls;
  const foreign = parseSse((await call('/api/rag/stream', { method: 'POST', body: body(other.documentId) }, other.cookie)).text).at(-1);
  assert.equal(foreign.data.status, 'answered');
  assert.equal(foreign.data.cached, false, 'another user must not hit the owner cache entry');
  assert.equal(generateCalls - calls, 1);
  const leakAttempt = parseSse((await call('/api/rag/stream', { method: 'POST', body: body(owner.documentId) }, other.cookie)).text);
  const leakDone = leakAttempt.at(-1).data;
  assert.ok(leakDone.citations.every(c => c.documentId === other.documentId), 'citations must only reference the caller documents');
});

test('a cache entry is dropped when the user changes their library', async () => {
  const { cookie, documentId } = await setup('invalidate-user', CHAPTERS);
  mockReply = 'Chlorophyll captures light energy [source:1].';
  const body = JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] });
  await call('/api/rag/stream', { method: 'POST', body }, cookie);
  await call('/api/books', { method: 'PUT', body: JSON.stringify({ title: 'Updated', format: 'txt', chapters: CHAPTERS }) }, cookie);
  const after = parseSse((await call('/api/rag/stream', { method: 'POST', body }, cookie)).text).at(-1);
  assert.equal(after.data.cached, false);
});

test('empty questions and unauthenticated streams are rejected before streaming starts', async () => {
  const empty = await call('/api/rag/stream', { method: 'POST', body: JSON.stringify({ question: '  ' }) }, '');
  assert.equal(empty.response.status, 401);
});

test('streaming explain returns citation-verified explanations and caches them per user', async () => {
  const { cookie, documentId } = await setup('explain-user', CHAPTERS);
  mockReply = 'Water is split to release oxygen [source:1]. This is an unsourced guess.';
  const body = JSON.stringify({ text: 'Water is split', documentIds: [documentId] });
  const before = generateCalls;
  const first = parseSse((await call('/api/explain/stream', { method: 'POST', body }, cookie)).text);
  assert.equal(first[0].event, 'sources');
  assert.ok(first.filter(e => e.event === 'token').length > 1, 'explanation must stream');
  const done = first.at(-1).data;
  assert.equal(done.status, 'answered');
  assert.equal(done.explanation, 'Water is split to release oxygen [source:1].');
  assert.equal(done.citations[0].documentId, documentId);
  assert.doesNotMatch(done.explanation, /unsourced/);

  const second = parseSse((await call('/api/explain/stream', { method: 'POST', body }, cookie)).text).at(-1).data;
  assert.equal(second.cached, true);
  assert.equal(generateCalls - before, 1, 'second explain must be served from cache');
});

test('streaming explain rejects empty selections and unauthenticated callers', async () => {
  const anon = await call('/api/explain/stream', { method: 'POST', body: JSON.stringify({ text: 'x' }) }, '');
  assert.equal(anon.response.status, 401);
  const { cookie } = await setup('explain-empty', CHAPTERS);
  const empty = await call('/api/explain/stream', { method: 'POST', body: JSON.stringify({ text: '   ' }) }, cookie);
  assert.equal(empty.response.status, 400);
});
