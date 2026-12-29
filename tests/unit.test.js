// Pure-logic and retrieval-engine unit tests.
// These exercise the internals of server.js without any HTTP or model calls.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'margin-unit-'));
process.env.DATA_DIR = dataDir;
process.env.NODE_ENV = 'test';
process.env.OLLAMA_URL = 'http://127.0.0.1:1';
delete process.env.OLLAMA_EMBED_MODEL;

const app = require('../server.js');
const db = app.locals.db;
const {
  chunkChapters, cosineSimilarity, documentHash, attachParentContext,
  contextForPrompt, percentile, findExpectedChunkIds, bm25Search, buildHeatmap, utcDayKey,
} = app.locals.internals;

test.after(() => {
  try { db.close(); } catch { /* already closed */ }
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('chunkChapters splits long paragraphs on sentence and word boundaries', () => {
  const long = `${'Alpha beta gamma delta. '.repeat(60)}`;
  const chunks = chunkChapters([{ title: 'Chapter 1', page: 3, text: long }], 400, 40);
  assert.ok(chunks.length > 1, 'long paragraph must produce several chunks');
  for (const chunk of chunks) {
    assert.equal(chunk.chapter, 'Chapter 1');
    assert.equal(chunk.page, 3);
    assert.ok(chunk.text.length <= 460, `chunk too long: ${chunk.text.length}`);
    assert.ok(chunk.charOffset >= 0);
  }
});

test('chunkChapters keeps short paragraphs intact and skips empties', () => {
  const chunks = chunkChapters([
    { title: 'A', text: 'Short paragraph one.' },
    { title: 'A', text: '   \n\n  ' },
    { title: 'B', text: 'Short paragraph two.' },
  ]);
  assert.equal(chunks.length, 2);
  assert.deepEqual(chunks.map(chunk => chunk.text), ['Short paragraph one.', 'Short paragraph two.']);
  assert.equal(chunks[1].chapter, 'B');
});

test('chunkChapters tracks character offsets across chapters', () => {
  const chunks = chunkChapters([
    { title: 'One', text: 'First chapter text.' },
    { title: 'Two', text: 'Second chapter text.' },
  ]);
  assert.equal(chunks[1].charOffset, 'First chapter text.'.length + 2);
});

test('documentHash is deterministic and changes with content', () => {
  const chapters = [{ title: 'A', text: 'Body' }];
  assert.equal(documentHash(chapters), documentHash([{ title: 'A', text: 'Body' }]));
  assert.notEqual(documentHash(chapters), documentHash([{ title: 'A', text: 'Different' }]));
});

test('cosineSimilarity handles identical, orthogonal, and malformed vectors', () => {
  assert.equal(cosineSimilarity([1, 0], [1, 0]), 1);
  assert.equal(cosineSimilarity([1, 0], [0, 1]), 0);
  assert.equal(cosineSimilarity([1, 2], [1, 2, 3]), 0);
  assert.equal(cosineSimilarity([], []), 0);
  assert.equal(cosineSimilarity([0, 0], [0, 0]), 0);
  const scaled = cosineSimilarity([1, 2, 3], [2, 4, 6]);
  assert.ok(Math.abs(scaled - 1) < 1e-12, 'parallel vectors must be ~1');
});

test('percentile is null for empty input and clamps at the top', () => {
  assert.equal(percentile([], 0.95), null);
  assert.equal(percentile([1, 2, 3, 4], 0), 1);
  assert.equal(percentile([1, 2, 3, 4], 0.5), 2);
  assert.equal(percentile([1, 2, 3, 4], 0.95), 4);
  assert.equal(percentile([1, 2, 3, 4], 1), 4);
});

test('attachParentContext expands with neighbours and respects the character cap', () => {
  const now = Date.now();
  const user = db.prepare('INSERT INTO users (username,password_salt,password_hash,created_at) VALUES (?,?,?,?)')
    .run('context-user', 'c2FsdA', 'aGFzaA', now);
  const document = db.prepare(`INSERT INTO documents
    (user_id,title,author,format,sha256,chapters_json,status,updated_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(Number(user.lastInsertRowid), 'Context Book', 'Tester', 'txt', 'hash-context', '[]', 'indexed', now, now);
  const documentId = Number(document.lastInsertRowid);
  const insert = db.prepare(`INSERT INTO chunks
    (document_id,user_id,chunk_index,chapter,page_number,text,char_offset,embedding_json,embedding_model,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (let index = 0; index < 5; index += 1) {
    insert.run(documentId, Number(user.lastInsertRowid), index, 'Chapter', null, `chunk-${index}-${'x'.repeat(200)}`, index * 210, '[]', '', now);
  }
  const rows = [{ chunkId: 10, documentId, chunkIndex: 2, title: 'Context Book', text: `chunk-2-${'x'.repeat(200)}` }];
  const expanded = attachParentContext(rows, 1, 2400);
  assert.ok(expanded[0].contextText.includes('chunk-1-'));
  assert.ok(expanded[0].contextText.includes('chunk-3-'));
  assert.ok(!expanded[0].contextText.includes('chunk-0-'));
  assert.ok(!expanded[0].contextText.includes('chunk-4-'));
  assert.ok(expanded[0].contextText.length <= 2400, 'context must respect the cap');

  const capped = attachParentContext(
    [{ chunkId: 11, documentId, chunkIndex: 2, title: 'Context Book', text: `chunk-2-${'x'.repeat(200)}` }],
    2, 300,
  );
  assert.ok(capped[0].contextText.length <= 300, 'tight cap is honoured');
  assert.equal(capped[0].contextText, `chunk-2-${'x'.repeat(200)}`);
});

test('attachParentContext leaves rows without a chunk index untouched', () => {
  const rows = [{ chunkId: 1, documentId: 1, text: 'standalone' }];
  const expanded = attachParentContext(rows, 1, 100);
  assert.equal(expanded[0].contextText, 'standalone');
  assert.equal(expanded[0].contextRadius, 0);
});

test('contextForPrompt labels sources and falls back to chunk text', () => {
  const prompt = contextForPrompt([
    { title: 'Book', chapter: 'C1', contextText: 'expanded body', text: 'raw' },
    { title: 'Book', text: 'second' },
  ]);
  assert.match(prompt, /\[source:1\] Book — C1\nexpanded body/);
  assert.match(prompt, /\[source:2\] Book\nsecond/);
});

test('bm25Search ranks the best matching chunk first and is case insensitive', () => {
  const now = Date.now();
  const user = db.prepare('INSERT INTO users (username,password_salt,password_hash,created_at) VALUES (?,?,?,?)')
    .run('unit-user', 'c2FsdA', 'aGFzaA', now);
  const userId = Number(user.lastInsertRowid);
  const document = db.prepare(`INSERT INTO documents
    (user_id,title,author,format,sha256,chapters_json,status,updated_at,created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`)
    .run(userId, 'Unit Book', 'Tester', 'txt', 'hash-unit', '[]', 'indexed', now, now);
  const documentId = Number(document.lastInsertRowid);
  const insert = db.prepare(`INSERT INTO chunks
    (document_id,user_id,chunk_index,chapter,page_number,text,char_offset,embedding_json,embedding_model,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`);
  const texts = [
    'The mitochondria is the powerhouse of the cell.',
    'Photosynthesis converts light energy into chemical energy in chloroplasts.',
    'Mitochondria generate ATP through oxidative phosphorylation.',
    'A recipe for tomato soup with basil and cream.',
  ];
  texts.forEach((text, index) => insert.run(documentId, userId, index, 'Chapter', index + 1, text, index * 100, '[]', '', now));

  const results = bm25Search(userId, [], 'mitochondria ATP', 5);
  assert.ok(results.length >= 2);
  assert.equal(results[0].title, 'Unit Book');
  assert.ok(results.some(row => row.text.includes('powerhouse')));
  assert.ok(results.some(row => row.text.includes('oxidative phosphorylation')));
  assert.ok(!results.some(row => row.text.includes('tomato soup')));
  assert.ok(results[0].score > 0 && results[0].score <= 1);

  assert.deepEqual(bm25Search(userId, [], '   '), [], 'blank queries return nothing');
  assert.deepEqual(bm25Search(userId, [documentId + 999], 'mitochondria'), [], 'foreign documents are excluded');
});

test('findExpectedChunkIds matches substrings and escapes LIKE wildcards', () => {
  const userId = db.prepare('SELECT id FROM users WHERE username=?').get('unit-user').id;
  const exact = findExpectedChunkIds(userId, { expectedTexts: ['powerhouse of the cell'], documentIds: [] });
  assert.equal(exact.size, 1);
  const wildcard = findExpectedChunkIds(userId, { expectedTexts: ['%'], documentIds: [] });
  assert.equal(wildcard.size, 0, 'LIKE metacharacters must be escaped');
  const scoped = findExpectedChunkIds(userId, { expectedTexts: ['powerhouse'], documentIds: [99999] });
  assert.equal(scoped.size, 0);
});

test('buildHeatmap aggregates minutes per UTC day and computes streaks', () => {
  const now = Date.UTC(2026, 11, 29, 12, 0, 0);
  const day = offset => now - offset * 86400000;
  const sessions = [
    { created_at: day(0), seconds: 1800 },   // today: 30 min
    { created_at: day(1), seconds: 600 },    // yesterday: 10 min
    { created_at: day(2), seconds: 60 },     // two days ago: 1 min
    { created_at: day(5), seconds: 3600 },   // isolated day five days ago
    { created_at: day(6), seconds: 60 },
    { created_at: day(7), seconds: 60 },
  ];
  const heatmap = buildHeatmap(sessions, now, 30);
  assert.equal(heatmap.days.length, 30);
  assert.equal(heatmap.days.at(-1).date, '2026-12-29');
  assert.equal(heatmap.days.at(-1).minutes, 30);
  assert.equal(heatmap.currentStreak, 3);
  assert.equal(heatmap.longestStreak, 3);
  assert.equal(heatmap.activeDays, 6);
  assert.equal(heatmap.totalMinutes, 30 + 10 + 1 + 60 + 1 + 1);
});

test('buildHeatmap keeps a streak alive through today when today is still empty', () => {
  const now = Date.UTC(2026, 11, 29, 8, 0, 0);
  const yesterday = now - 86400000;
  const heatmap = buildHeatmap([{ created_at: yesterday, seconds: 120 }], now, 10);
  assert.equal(heatmap.currentStreak, 1);
  assert.equal(heatmap.days.at(-1).minutes, 0);
});

test('buildHeatmap is empty for a user with no reading', () => {
  const heatmap = buildHeatmap([], Date.UTC(2026, 0, 1), 7);
  assert.equal(heatmap.currentStreak, 0);
  assert.equal(heatmap.longestStreak, 0);
  assert.equal(heatmap.totalMinutes, 0);
});

test('utcDayKey formats timestamps as YYYY-MM-DD', () => {
  assert.equal(utcDayKey(Date.UTC(2027, 1, 3, 23, 59)), '2027-02-03');
});
