// HTTP contract tests for the public API surface, including the new
// health, stats, export, reading-session, explain, document-management,
// password-rotation and session-management endpoints.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-api-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_URL = 'http://127.0.0.1:1';
process.env.OLLAMA_MODEL = 'not-installed';
delete process.env.OLLAMA_EMBED_MODEL;

const app = require('../server.js');
const server = app.listen(0);
const origin = `http://127.0.0.1:${server.address().port}`;
const PASSWORD = 'a-very-secure-password';

async function request(url, options = {}, cookie = '') {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers.Origin = origin;
    headers['Sec-Fetch-Site'] = 'same-origin';
    headers['Content-Type'] = 'application/json';
  }
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${origin}${url}`, { ...options, headers });
  const text = await response.text();
  let body = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return {
    response, body, text,
    cookie: response.headers.get('set-cookie')?.split(';')[0] || '',
  };
}

async function register(username, password = PASSWORD) {
  return request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

async function login(username, password = PASSWORD) {
  return request('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ username, password }),
  });
}

async function seedDocument(cookie, overrides = {}) {
  return request('/api/books', {
    method: 'PUT',
    body: JSON.stringify({
      title: 'Api Test Book',
      author: 'Tester',
      format: 'txt',
      chapters: [{ title: 'Chapter One', text: 'The enzyme catalyses the reaction at room temperature.' }],
      ...overrides,
    }),
  }, cookie);
}

test.after(async () => {
  await new Promise(resolve => server.close(resolve));
  app.locals.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('health reports a live database and uptime', async () => {
  const result = await request('/api/health');
  assert.equal(result.response.status, 200);
  assert.equal(result.body.status, 'ok');
  assert.equal(result.body.database, 'ok');
  assert.ok(result.body.uptimeSeconds >= 0);
  assert.ok(result.body.version);
});

test('registration validates usernames and passwords and rejects duplicates', async () => {
  const weak = await register('good-name', 'short');
  assert.equal(weak.response.status, 400);
  assert.match(weak.body.error, /12 and 128/);

  const badName = await register('a', PASSWORD);
  assert.equal(badName.response.status, 400);

  const ok = await register('api-user');
  assert.equal(ok.response.status, 201);
  assert.equal(ok.body.user.username, 'api-user');

  const duplicate = await register('api-user');
  assert.equal(duplicate.response.status, 409);
});

test('login rejects wrong credentials and accepts correct ones', async () => {
  const wrong = await login('api-user', 'wrong-password-here');
  assert.equal(wrong.response.status, 401);
  const right = await login('api-user');
  assert.equal(right.response.status, 200);
  assert.equal(right.body.user.username, 'api-user');
});

test('stats, reading sessions and export reflect the signed-in user', async () => {
  const { cookie } = await login('api-user');
  const empty = await request('/api/stats', {}, cookie);
  assert.equal(empty.response.status, 200);
  assert.equal(empty.body.stats.documents, 0);
  assert.equal(empty.body.stats.readingSeconds, 0);

  const saved = await seedDocument(cookie);
  assert.equal(saved.response.status, 201);
  const { documents } = (await request('/api/documents', {}, cookie)).body;
  assert.equal(documents.length, 1);
  const documentId = documents[0].id;

  const badSession = await request('/api/reading-session', {
    method: 'POST', body: JSON.stringify({ documentId, seconds: 0 }),
  }, cookie);
  assert.equal(badSession.response.status, 400);

  const foreignSession = await request('/api/reading-session', {
    method: 'POST', body: JSON.stringify({ documentId: documentId + 500, seconds: 30 }),
  }, cookie);
  assert.equal(foreignSession.response.status, 404);

  const session = await request('/api/reading-session', {
    method: 'POST', body: JSON.stringify({ documentId, seconds: 42 }),
  }, cookie);
  assert.equal(session.response.status, 201);

  const stats = await request('/api/stats', {}, cookie);
  assert.equal(stats.body.stats.documents, 1);
  assert.equal(stats.body.stats.chunks, 1);
  assert.equal(stats.body.stats.readingSeconds, 42);
  assert.equal(stats.body.stats.activeDays, 1);
  assert.equal(stats.body.stats.activeBookTitle, 'Api Test Book');
  assert.ok(stats.body.stats.progressPercent >= 0);

  const exported = await request('/api/export', {}, cookie);
  assert.equal(exported.response.status, 200);
  assert.equal(exported.body.documents.length, 1);
  assert.equal(exported.body.documents[0].title, 'Api Test Book');
  assert.ok(exported.body.exportedAt);
  assert.deepEqual(exported.body.notes, []);
});

test('explain abstains clearly when no local model is configured', async () => {
  const { cookie } = await login('api-user');
  const empty = await request('/api/explain', {
    method: 'POST', body: JSON.stringify({ text: '' }),
  }, cookie);
  assert.equal(empty.response.status, 400);

  const result = await request('/api/explain', {
    method: 'POST', body: JSON.stringify({ text: 'The enzyme catalyses the reaction.' }),
  }, cookie);
  assert.equal(result.response.status, 503);
  assert.equal(result.body.status, 'model_unavailable');
  assert.match(result.body.error, /Ollama/);
});

test('document detail and deletion are owner-scoped', async () => {
  const { cookie } = await login('api-user');
  const { documents } = (await request('/api/documents', {}, cookie)).body;
  const documentId = documents[0].id;

  const detail = await request(`/api/documents/${documentId}`, {}, cookie);
  assert.equal(detail.response.status, 200);
  assert.equal(detail.body.document.title, 'Api Test Book');
  assert.equal(detail.body.document.chunkCount, 1);
  assert.equal(detail.body.document.status, 'indexed');

  const other = await register('api-user-two');
  assert.equal(other.response.status, 201);
  const forbidden = await request(`/api/documents/${documentId}`, {}, other.cookie);
  assert.equal(forbidden.response.status, 404);
  const forbiddenDelete = await request(`/api/documents/${documentId}`, { method: 'DELETE' }, other.cookie);
  assert.equal(forbiddenDelete.response.status, 404);

  const removed = await request(`/api/documents/${documentId}`, { method: 'DELETE' }, cookie);
  assert.equal(removed.response.status, 204);
  const gone = await request(`/api/documents/${documentId}`, {}, cookie);
  assert.equal(gone.response.status, 404);
  const stats = await request('/api/stats', {}, cookie);
  assert.equal(stats.body.stats.documents, 0);
});

test('password rotation requires the current password and invalidates old credentials', async () => {
  const { cookie } = await login('api-user');
  const wrong = await request('/api/auth/password', {
    method: 'POST', body: JSON.stringify({ currentPassword: 'not-the-password', nextPassword: 'another-secure-password' }),
  }, cookie);
  assert.equal(wrong.response.status, 401);

  const weak = await request('/api/auth/password', {
    method: 'POST', body: JSON.stringify({ currentPassword: PASSWORD, nextPassword: 'short' }),
  }, cookie);
  assert.equal(weak.response.status, 400);

  const rotated = await request('/api/auth/password', {
    method: 'POST', body: JSON.stringify({ currentPassword: PASSWORD, nextPassword: 'another-secure-password' }),
  }, cookie);
  assert.equal(rotated.response.status, 200);

  const oldLogin = await login('api-user', PASSWORD);
  assert.equal(oldLogin.response.status, 401);
  const newLogin = await login('api-user', 'another-secure-password');
  assert.equal(newLogin.response.status, 200);
});

test('sessions can be listed and revoked, and revocation is owner-scoped', async () => {
  const { cookie } = await login('api-user', 'another-secure-password');
  const listed = await request('/api/sessions', {}, cookie);
  assert.equal(listed.response.status, 200);
  assert.ok(listed.body.sessions.length >= 1);
  assert.equal(listed.body.sessions.filter(item => item.current).length, 1);
  assert.ok(listed.body.sessions.every(item => item.sid.length === 8));

  const invalid = await request('/api/sessions/bad id', { method: 'DELETE' }, cookie);
  assert.equal(invalid.response.status, 400);

  const other = await login('api-user-two');
  const foreign = await request(`/api/sessions/${listed.body.sessions[0].sid}`, { method: 'DELETE' }, other.cookie);
  assert.equal(foreign.response.status, 404);

  const revoked = await request(`/api/sessions/${listed.body.sessions[0].sid}`, { method: 'DELETE' }, cookie);
  assert.equal(revoked.response.status, 204);
  const after = await request('/api/sessions', {}, cookie);
  assert.equal(after.response.status, 401, 'revoking the current session must sign the user out');
});

test('cross-origin writes are rejected and malformed bodies return 400', async () => {
  const hostile = await fetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example', 'Sec-Fetch-Site': 'cross-site' },
    body: JSON.stringify({ username: 'api-user', password: 'another-secure-password' }),
  });
  assert.equal(hostile.status, 403);

  const broken = await fetch(`${origin}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin, 'Sec-Fetch-Site': 'same-origin' },
    body: '{not json',
  });
  assert.equal(broken.status, 400);
  const body = await broken.json();
  assert.match(body.error, /valid JSON/);
});

test('reading heatmap is returned for the signed-in user', async () => {
  const { cookie } = await login('api-user', 'another-secure-password');
  const heatmap = await request('/api/insights/heatmap', {}, cookie);
  assert.equal(heatmap.response.status, 200);
  assert.equal(heatmap.body.days.length, 365);
  assert.ok(heatmap.body.currentStreak >= 0);
  const anon = await request('/api/insights/heatmap');
  assert.equal(anon.response.status, 401);
});

test('unknown API routes return a JSON 404', async () => {
  const result = await request('/api/does-not-exist');
  assert.equal(result.response.status, 404);
  assert.equal(result.body.error, 'Not found.');
});
