// End-to-end smoke test: boots the real server on a random port with a
// throwaway data directory and walks the critical path a user takes.
// Usage: npm run smoke
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-smoke-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_URL = 'http://127.0.0.1:1';

const app = require('../server.js');
const PASSWORD = 'smoke-test-password-123';

const steps = [];
function check(name, condition, detail = '') {
  steps.push({ name, ok: Boolean(condition), detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const server = await new Promise(resolve => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const call = async (url, options = {}, cookie = '') => {
    const headers = { ...(options.headers || {}) };
    if (options.method && options.method !== 'GET') {
      headers.Origin = origin; headers['Sec-Fetch-Site'] = 'same-origin'; headers['Content-Type'] = 'application/json';
    }
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(`${origin}${url}`, { ...options, headers });
    const text = await response.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { body = text; }
    return { status: response.status, body, cookie: response.headers.get('set-cookie')?.split(';')[0] || '' };
  };

  try {
    const health = await call('/api/health');
    check('health endpoint reports database ok', health.status === 200 && health.body.database === 'ok');

    const page = await fetch(`${origin}/`);
    check('landing page serves HTML', page.status === 200 && (await page.text()).includes('<html'));

    const registered = await call('/api/auth/register', { method: 'POST', body: JSON.stringify({ username: 'smoke-user', password: PASSWORD }) });
    check('register creates an account', registered.status === 201);
    const cookie = registered.cookie;

    const saved = await call('/api/books', {
      method: 'PUT', cookie,
      body: JSON.stringify({ title: 'Smoke Book', format: 'txt', chapters: [{ title: 'One', text: 'Cells divide through mitosis to produce two identical daughter cells.' }] }),
    }, cookie);
    check('upload a book (PUT /api/books)', saved.status === 201, `status ${saved.status}`);

    const search = await call('/api/search?q=mitosis', {}, cookie);
    check('keyword search finds the passage', search.status === 200 && search.body.results.length > 0);

    const documentId = (await call('/api/documents', {}, cookie)).body.documents[0].id;
    const session = await call('/api/reading-session', { method: 'POST', body: JSON.stringify({ documentId, seconds: 60 }) }, cookie);
    check('reading session is recorded', session.status === 201);

    const stats = await call('/api/stats', {}, cookie);
    check('stats reflect the reading session', stats.body?.stats?.readingSeconds === 60 && stats.body.stats.documents === 1);

    const exported = await call('/api/export', {}, cookie);
    check('library export contains the book', exported.status === 200 && exported.body.documents.length === 1);

    const unauth = await call('/api/documents');
    check('unauthenticated access is rejected', unauth.status === 401);

    const streamed = await fetch(`${origin}/api/rag/stream`, {
      method: 'POST',
      headers: { Cookie: cookie, Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How do cells divide?', documentIds: [documentId] }),
    });
    const streamText = await streamed.text();
    check('streaming RAG emits sources and a done event', streamed.status === 200 && streamText.includes('event: sources') && streamText.includes('event: done'));
    check('streaming without a local model abstains instead of hallucinating', /"status":"(abstained|model_unavailable)"/.test(streamText));

    const removed = await call(`/api/documents/${documentId}`, { method: 'DELETE' }, cookie);
    check('document deletion succeeds', removed.status === 204);
  } catch (error) {
    check('smoke run completed without exceptions', false, error.message);
  } finally {
    await new Promise(resolve => server.close(resolve));
    app.locals.closeDatabase();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const failed = steps.filter(step => !step.ok);
  console.log(`\n${steps.length - failed.length}/${steps.length} smoke checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
