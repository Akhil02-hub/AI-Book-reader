# Security

- Passwords are hashed with scrypt and never stored in plaintext.
- Sessions are server-side and rotate after authentication.
- State-changing endpoints verify same-origin requests.
- API rate limits protect authentication and progress updates.
- Private document, chunk, highlight, note, and evaluation queries are filtered by `user_id`.
- Account deletion removes the user and cascades private records.
- Uploaded text is treated as untrusted RAG content and is not allowed to replace system instructions.
- No AI API key is required in the browser.
- Production startup requires a strong `SESSION_SECRET` and `APP_ORIGIN`.
