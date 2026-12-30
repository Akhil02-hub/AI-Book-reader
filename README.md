# Free AI Book Reader

A private, multi-user book reader with personal reading progress and built-in read-aloud controls.

Each user gets a private reading space with one active book at a time. Upload a book, continue from where you left off, and listen to it using your browser's speech synthesis.

## Features

- **Multi-user accounts:** Anyone can create an account. The application does not impose a maximum account count.
- **Private books:** Each account has its own private book.
- **Multiple file formats:** Upload EPUB, PDF, TXT, or Markdown files.
- **Reading progress:** Automatically save and restore each user's reading position.
- **Read aloud:** Listen to your book using available browser speech synthesis voices.
- **Live highlighting:** Highlight the current sentence and word while reading aloud.
- **Speech controls:** Pause, resume, and stop speech while preserving progress.
- **Automatic replacement:** Uploading a new book replaces the previous book for that account.
- **Persistent storage:** Accounts, books, sessions, and reading progress are stored in SQLite.

## Requirements

- Node.js **22.5 or newer** (uses the built-in `node:sqlite` module — no native compilation needed)
- npm
- A modern web browser

## Run Locally

Clone or download the project, then open its directory in PowerShell.

Install dependencies:

```powershell
npm install
```

Start the application:

```powershell
npm start
```

Open the application in your browser:

<http://127.0.0.1:3000>

The application automatically creates the SQLite database at:

```text
data/margin.sqlite
```

Keep the `data` directory to preserve accounts, books, sessions, and reading progress.

## Create an Account

1. Open the application.
2. Select the sign-up option.
3. Enter a username and password.
4. Create your account and sign in.

**Username requirements:**
- Minimum 3 characters.
- Maximum 24 characters.
- Allowed characters: letters, numbers, dots, dashes, and underscores.

**Password requirements:**
- Minimum 12 characters.

## Reading Books

1. Sign in to your account.
2. Upload an EPUB, PDF, TXT, or Markdown file.
3. Open the uploaded book and start reading.
4. Your reading position is saved to your account.
5. Return later to continue from your previous position.

Uploading another book replaces the currently stored book for that account. Other users' books and reading progress remain separate.

### Supported File Formats

| Format | Support |
|---|---|
| EPUB | Supported |
| PDF | Supported |
| TXT | Supported |
| Markdown | Supported |

EPUB and PDF text extraction runs inside the browser using locally bundled parser libraries.

**File size limits:**
- Maximum uploaded file size: 50 MB.
- Maximum extracted text size: 14 MB.

**Scanned PDFs:** PDFs containing scanned images without a selectable text layer require OCR processing before uploading.

## Read-Aloud Controls

Margin Reader uses your browser's built-in speech synthesis functionality.

Available controls:

- Play: Start reading aloud.
- Pause: Temporarily pause speech.
- Resume: Continue reading.
- Stop: Stop speech while preserving progress.

While speech is running, the application highlights the current sentence and word.

Available voices depend on your operating system and browser.

## Production Deployment

For production use, deploy the Node.js server behind an HTTPS reverse proxy.

Set the required environment variables before starting the application:

```powershell
$env:NODE_ENV = 'production'
$env:SESSION_SECRET = '<random secret of at least 32 bytes>'
$env:APP_ORIGIN = 'https://reader.example.com'
$env:TRUST_PROXY = '1'

npm start
```

Replace `https://reader.example.com` with your actual public application URL.

### Generate a Secure Session Secret

Run this command in PowerShell:

```powershell
node -e "console.log(require('node:crypto').randomBytes(48).toString('hex'))"
```

Use the generated value for `SESSION_SECRET`.

**Production requirements:**

- Use HTTPS for all application traffic.
- Configure a unique session secret.
- Set the correct public application origin.
- Enable proxy trust only when running behind a correctly configured trusted reverse proxy.
- Store secrets in your deployment platform's secret manager.
- Never commit secrets to source control.
- Store the SQLite database and backups on encrypted storage.
- Restrict database and backup access to the required service account.

The production session cookie uses the `Secure`, `HttpOnly`, and `SameSite=Strict` attributes, along with the `__Host-` prefix.

## Security

Margin Reader includes several security measures:

| Security Measure | Implementation |
|---|---|
| Password protection | Salted password hashing using Node.js `scrypt` |
| Password storage | Plaintext passwords are never stored |
| Session management | Server-side sessions persisted in SQLite |
| Session rotation | Sessions are rotated during sign-in |
| Login protection | Authentication attempts are rate limited |
| Request protection | State-changing requests require a same-origin `Origin` header |
| Security headers | Helmet security headers |
| Content protection | Content Security Policy (CSP) |
| Input handling | User-provided text is escaped before rendering |
| Database protection | SQL queries use bound parameters |
| Account isolation | Users can only access their own books and reading progress |

## Database and Scalability

Margin Reader uses SQLite for persistent storage.

A single SQLite-backed application instance is suitable for modest deployments. Actual capacity depends on server resources, database activity, book sizes, and concurrent users.

The application does not enforce a maximum number of accounts. However, this does not mean that server capacity is unlimited.

For deployments requiring multiple application instances:

- Use a shared database and session store.
- Use a shared rate-limit store.
- Consider a managed database such as PostgreSQL.
- Configure shared storage and appropriate backup procedures.
- Monitor application performance and database activity.

## Data Persistence

The application stores its data in:

```text
data/
└── margin.sqlite
```

This database contains persistent application data, including accounts, books, sessions, and reading progress.

**Important:** Back up the database regularly. Do not delete the `data` directory unless you intend to remove the locally stored application data.

## Important Notes

- Each account has one active book at a time.
- Uploading a new book replaces that account's existing book.
- Reading progress is stored separately for each account.
- Scanned PDF pages use browser OCR where selectable text is unavailable.
- Speech synthesis depends on browser and operating system support.
- Production deployment requires HTTPS and secure secret management.
- Keep Node.js and project dependencies updated.

No web application can guarantee perfect security. Regular updates, secure deployment practices, encrypted backups, and monitoring are essential.

---

**Margin Reader** — Your personal space to read, listen, and continue where you left off.

## AI 2.0 Features

- PDF, EPUB, TXT, Markdown, and DOCX ingestion.
- PDF scanned-page OCR with Tesseract.js.
- Private document and chunk storage in SQLite.
- Paragraph-aware chunking and duplicate detection by SHA-256.
- SQLite FTS5 BM25 retrieval restricted to the signed-in user's documents.
- Optional Ollama embeddings, cosine semantic retrieval, reciprocal-rank fusion, and score-fusion reranking.
- Optional Ollama integration for grounded generation; no paid API is required.
- Citation validation and uncited-claim filtering against retrieved passages, plus an honest model-unavailable state.
- Persistent server-side notes and highlights.
- Multi-book research, model-grounded summaries/quizzes/flashcards/mind maps, and spaced-repetition reviews.
- Labeled Recall@K, Precision@K, MRR, nDCG@K, latency and source-citation benchmark runs.
- Same-question comparisons across installed Ollama models and user-private retrieval trace inspection.
- Multi-book library switching, settings, and account deletion.
- Account deletion cascades private application records.
- **Streaming grounded answers** over Server-Sent Events (`POST /api/rag/stream`): sources appear first, tokens stream live, and the final answer is citation-verified.
- **Small-to-big retrieval**: matched passages are expanded with their neighbouring chunks for context, while citations still point at the exact matched passage.
- **Per-user answer cache** with TTL and automatic invalidation when a library changes; keys are user-scoped so answers never cross accounts.
- **Reading analytics**: time-on-book tracking, active reading days, flashcard load, and an Insights dashboard.
- **Library export** as portable JSON (metadata, notes, highlights, study items; raw book text excluded).
- **Document management**: inspect a book's indexing status and delete it with full cascade.
- **Session management**: list and revoke signed-in sessions; password rotation invalidates other sessions.
- **Operations**: `GET /api/health` (database probe), request IDs and latency logging, and JSON error responses on every route.

## Optional Local Ollama Setup

Install Ollama, then run a local model:

```powershell
ollama pull llama3.2
$env:OLLAMA_URL='http://127.0.0.1:11434'
$env:OLLAMA_MODEL='llama3.2'
npm start
```

For local semantic retrieval, install an Ollama embedding model and configure `OLLAMA_EMBED_MODEL` to its exact installed name. Then sign in, open **AI Lab**, and explicitly select **Embed chunks** for each document. Vectors are tagged by model to prevent incompatible vector comparisons.

Ollama is optional. The reader remains usable without it; generation features report a configuration error rather than inventing answers. Scanned-PDF OCR processes pages in the browser; the first use asks permission to download open-source English language data from jsDelivr. The PDF itself is not sent to that host.

The evaluation demo creates a self-authored greenhouse sample document and exact-phrase benchmark within the signed-in account. Retrieval metrics are calculated from those labels. Model comparison's expected-answer token coverage is a lexical proxy, not a human quality rating. Semantic faithfulness is not claimed as measured.

## Testing

```powershell
npm run check   # syntax checks
npm run lint    # ESLint (flat config)
npm test        # 29 tests: integration, HTTP contract, unit, AI engineering
npm run smoke   # boots the real server and walks the critical user path
npm run test:e2e # drives the real UI in headless Chrome (set CHROME_PATH)
npm start
```

Browser tests register a reader, upload a book, select text to explain it, stream a chat answer, check the heatmap and security settings, and check the phone layout. They need a Chrome or Chromium binary: set `CHROME_PATH=/path/to/chrome`. Without it the suite is skipped with a message.

The suite is layered: `tests/unit.test.js` covers chunking, cosine similarity, BM25 ranking, parent-context expansion and percentile maths; `tests/api.test.js` covers the HTTP contract, validation, owner-scoped access and session security; `tests/ai.test.js` covers streaming RAG, citation verification, caching and cross-account isolation against a deterministic mock Ollama; `tests/server.test.js` covers the end-to-end RAG and evaluation flows; `scripts/smoke.js` is a production-like run of the critical path.
