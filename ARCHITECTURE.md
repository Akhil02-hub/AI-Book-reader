# Architecture

AI Book Reader is an Express application with static assets and SQLite persistence. Browser code handles PDF.js/EPUB/DOCX extraction, PDF OCR, read-aloud, highlights, and reading position. The server owns authentication, private data isolation, document indexing, hybrid retrieval, RAG, and optional Ollama generation.

## Components

- `server.js`: Express API, secure sessions, SQLite schema, chunking, hybrid retrieval, RAG, study, and evaluation endpoints.
- `app.js`: Reader UI, document parsing, speech synthesis, highlights, notes, study and research dialogs.
- `index.html` / `styles.css`: application shell and responsive product interface.
- `api/index.js`: Vercel serverless adapter.
- `documents` / `chunks`: persisted source library and retrieval units.
- `highlights` / `notes` / `study_items` / `evaluation_runs`: personal knowledge and study records.
- `evaluation_datasets` / `rag_traces`: user-scoped benchmark inputs and retrieval/generation traces.

## Request flow

1. The browser validates and extracts a document.
2. The API stores private document and chunk records under the authenticated user.
3. Search uses SQLite FTS5 BM25 over the user's chunk records, optionally fused with Ollama embeddings and cosine similarity.
4. A deterministic normalized score-fusion pass reranks candidates.
5. RAG sends retrieved passages plus a grounded prompt to Ollama when configured.
6. Citation indices and per-sentence citation coverage are checked against retrieved passages before the response reaches the UI.

## AI engineering layer

- **Hybrid retrieval**: FTS5 BM25 (user-scoped) fused with optional embedding cosine similarity via reciprocal-rank fusion, then a deterministic score-fusion rerank.
- **Small-to-big context**: each ranked chunk is expanded with its immediate neighbours (character-capped) before prompting; citations keep pointing at the exact matched chunk.
- **Streaming generation**: `/api/rag/stream` emits typed SSE events (`sources`, `token`, `done`, `error`). Upstream generation is aborted if the client disconnects.
- **Citation verification**: only sentences whose every `[source:N]` resolves to a retrieved passage are returned; coverage and uncited-claim counts are recorded in the trace. Unverifiable answers abstain rather than being presented as fact.
- **Caching**: a bounded TTL cache keyed by user, model, document set and question. Entries are invalidated when that user's library changes.
- **Observability**: every answer writes a retrieval trace (inputs, ranked evidence, latency, citation coverage) visible only to its owner.

## Quality gates

Unit, HTTP-contract, AI-engineering and end-to-end smoke suites run on `node:test` with no external services; the Ollama dependency is replaced by a deterministic mock in tests.

