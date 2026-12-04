const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-test-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_URL = 'http://127.0.0.1:1';
process.env.OLLAMA_MODEL = 'not-installed';
delete process.env.OLLAMA_EMBED_MODEL;

const app = require('../server.js');
const server = app.listen(0);
const address = server.address();
const origin = `http://127.0.0.1:${address.port}`;
let mockModel;

async function request(url, options = {}, cookie = '') {
  const headers = { ...(options.headers || {}) };
  if (options.method && options.method !== 'GET') {
    headers.Origin = origin;
    headers['Sec-Fetch-Site'] = 'same-origin';
    headers['Content-Type'] = 'application/json';
  }
  if (cookie) headers.Cookie = cookie;
  const response = await fetch(`${origin}${url}`, { ...options, headers });
  return { response, body: response.status === 204 ? null : await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function register(username) {
  const { response, body, cookie } = await request('/api/auth/register', {
    method: 'POST',
    body: JSON.stringify({ username, password: 'a-secure-test-password' }),
  });
  assert.equal(response.status, 201);
  assert.equal(body.user.username, username);
  return cookie;
}

test.after(async () => {
  if (mockModel) await new Promise(resolve => mockModel.close(resolve));
  await new Promise(resolve => server.close(resolve));
  app.locals.closeDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('authenticated documents, private search, evaluation, annotations, and unavailable-model flows work', async () => {
  const userCookie = await register('reader-one');
  const book = {
    title: 'Plant Science Notes',
    author: 'Test',
    format: 'txt',
    chapters: [{ title: 'Photosynthesis', text: 'Chlorophyll captures light energy during photosynthesis. The plant uses that energy to convert water and carbon dioxide into sugars.' }],
  };
  const saved = await request('/api/books', { method: 'PUT', body: JSON.stringify(book) }, userCookie);
  assert.equal(saved.response.status, 201);
  const library = await request('/api/documents', {}, userCookie);
  assert.equal(library.body.documents.length, 1);
  const documentId = library.body.documents[0].id;

  const search = await request('/api/search?q=chlorophyll', {}, userCookie);
  assert.equal(search.response.status, 200);
  assert.equal(search.body.results[0].title, 'Plant Science Notes');
  assert.ok(search.body.results[0].chunkId);

  const note = await request('/api/notes', {
    method: 'POST',
    body: JSON.stringify({ title: 'Key term', body: 'Chlorophyll captures light.', documentId }),
  }, userCookie);
  assert.equal(note.response.status, 201);
  const highlight = await request('/api/highlights', {
    method: 'POST',
    body: JSON.stringify({ text: 'Chlorophyll captures light energy.', documentId }),
  }, userCookie);
  assert.equal(highlight.response.status, 201);

  const dataset = await request('/api/evaluations/datasets', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Plant facts',
      cases: [{
        question: 'What captures light energy?',
        expectedTexts: ['Chlorophyll captures light energy'],
        expectedAnswer: 'Chlorophyll captures light energy.',
        documentIds: [documentId],
      }],
    }),
  }, userCookie);
  assert.equal(dataset.response.status, 201);
  const run = await request(`/api/evaluations/datasets/${dataset.body.id}/run`, {
    method: 'POST',
    body: JSON.stringify({ k: 5 }),
  }, userCookie);
  assert.equal(run.response.status, 200);
  assert.equal(run.body.metrics.recallAtK, 1);
  assert.equal(run.body.metrics.mrr, 1);
  assert.equal(run.body.metrics.labeledCaseCount, 1);

  const rag = await request('/api/rag/query', {
    method: 'POST',
    body: JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] }),
  }, userCookie);
  assert.equal(rag.response.status, 503);
  assert.equal(rag.body.status, 'model_unavailable');
  const traces = await request('/api/rag/traces', {}, userCookie);
  assert.equal(traces.body.traces.length, 1);
  assert.ok(traces.body.traces[0].trace.retrieved.length > 0);

  mockModel = http.createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const requestBody = JSON.parse(body || '{}');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (req.url === '/api/embed') {
        const { input } = requestBody;
        const inputs = Array.isArray(input) ? input : [input];
        res.end(JSON.stringify({ embeddings: inputs.map(() => [1, 0]) }));
      } else if (req.url === '/api/generate') {
        res.end(JSON.stringify({ response: 'Chlorophyll captures light energy [source:1]. Unsupported extra statement should be omitted.' }));
      } else {
        res.writeHead(404);
        res.end('{}');
      }
    });
  });
  await new Promise(resolve => mockModel.listen(0, '127.0.0.1', resolve));
  process.env.OLLAMA_URL = `http://127.0.0.1:${mockModel.address().port}`;
  const grounded = await request('/api/rag/query', {
    method: 'POST',
    body: JSON.stringify({ question: 'What captures light energy?', documentIds: [documentId] }),
  }, userCookie);
  assert.equal(grounded.response.status, 200);
  assert.equal(grounded.body.citations.length, 1);
  assert.equal(grounded.body.trace.uncitedClaimCount, 1);
  assert.doesNotMatch(grounded.body.answer, /Unsupported extra statement/);
  process.env.OLLAMA_EMBED_MODEL = 'test-embedding-model';
  const embedded = await request(`/api/documents/${documentId}/embed`, { method: 'POST', body: '{}' }, userCookie);
  assert.equal(embedded.response.status, 200);
  assert.equal(embedded.body.embeddedChunks, 1);
  const semanticSearch = await request('/api/search?q=unrelatedterm', {}, userCookie);
  assert.equal(semanticSearch.body.retrieval, 'hybrid');
  assert.equal(semanticSearch.body.results[0].semanticScore, 1);

  const demo = await request('/api/evaluations/demo', { method: 'POST', body: '{}' }, userCookie);
  assert.equal(demo.response.status, 201);
  const demoRun = await request(`/api/evaluations/datasets/${demo.body.datasetId}/run`, {
    method: 'POST',
    body: JSON.stringify({ k: 5 }),
  }, userCookie);
  assert.equal(demoRun.response.status, 200);
  assert.equal(demoRun.body.metrics.labeledCaseCount, 2);
  assert.equal(demoRun.body.metrics.recallAtK, 1);

  const noModel = await request('/api/study/generate', {
    method: 'POST',
    body: JSON.stringify({ kind: 'summary', documentIds: [documentId], question: 'chlorophyll photosynthesis light energy' }),
  }, userCookie);
  assert.equal(noModel.response.status, 503);
  assert.match(noModel.body.error, /Local study generation/);

  const otherCookie = await register('reader-two');
  const privateLibrary = await request('/api/documents', {}, otherCookie);
  assert.equal(privateLibrary.body.documents.length, 0);
  const privateNote = await request('/api/notes', {}, otherCookie);
  assert.equal(privateNote.body.notes.length, 0);
  const inaccessible = await request(`/api/documents/${documentId}/open`, { method: 'POST', body: '{}' }, otherCookie);
  assert.equal(inaccessible.response.status, 404);
});

test('unauthenticated search is rejected', async () => {
  const result = await request('/api/search?q=anything');
  assert.equal(result.response.status, 401);
});
