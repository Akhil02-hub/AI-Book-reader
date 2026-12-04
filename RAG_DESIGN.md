# RAG Design

## Ingestion

PDF text is extracted by PDF.js; scanned pages fall back to Tesseract.js. EPUB chapters are extracted from spine HTML. DOCX uses Mammoth. TXT and Markdown use browser text extraction. Chapters and text are sent to the server, where paragraph-aware chunks are created with configurable overlap.

## Retrieval

SQLite FTS5 provides BM25 keyword retrieval with title and chapter boosts across the indexed corpus. When `OLLAMA_EMBED_MODEL` is configured, the user can explicitly embed a document through AI Lab. Ollama `/api/embed` produces vectors that are tagged with the model identifier; retrieval computes cosine similarity only for matching model identifiers. Incompatible or missing vectors are excluded.

The hybrid retriever fuses lexical and semantic rank lists with reciprocal-rank fusion, then applies a deterministic normalized score-fusion reranker. The reranker is intentionally not described as a learned cross-encoder. Selecting several documents uses diversified results so one source does not automatically dominate the evidence panel.

## Generation

The optional Ollama provider receives only retrieved passages and is instructed to treat them as untrusted data and cite each factual sentence in `[source:N]` form. Citation identifiers are checked against the selected context; uncited or invalidly-cited statements are omitted, and the response abstains if no validated citation remains. This checks citation coverage and references, not semantic entailment; it is not proof of faithfulness.

## Citation rules

The server validates every `[source:N]` marker against the retrieved passage array. The UI exposes the citation title, chapter/page where available, and exact supporting passage text. Retrieval traces are scoped to the signed-in user and include retrieval scores, selected context, provider/model, and measured latency, but do not store private chain-of-thought.
