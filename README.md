# ICAI CA GPT

A self-hosted AI assistant for Chartered Accountancy work, built for members and students of the
Institute of Chartered Accountants of India.

Every part of it runs on hardware the institute controls. No question, no uploaded document and
no chat transcript leaves the building, which is the reason the project exists at all: the
material people wanted to ask about was exactly the material that could not be sent to a
commercial API.

---

## What it does

**Answers professional questions** on accounting, auditing, taxation, corporate law and the CA
curriculum, grounded in a curated knowledge base rather than in model memory alone.

**Reads documents.** PDF, Word, Excel, text, Markdown, JSON, JSONL and CSV, plus OCR for scanned
pages. A user can attach a file to a single question, or keep a private library that only they
can search.

**Searches the web** through a self-hosted SearXNG instance when a question needs current
information, with the results clearly separated from authoritative sources.

**Writes documents.** Ask for a Word file, a PDF, a spreadsheet or a slide deck and the answer
arrives as a real downloadable file, built from the content of the reply.

**Knows the date.** The host clock is NTP-synced and the current date, time and Indian financial
year are supplied to the model on every request, so deadline questions are answered against
today rather than against a training cut-off.

---

## Architecture

```
Browser ──► Node.js server ──► LM Studio (local) ──► Gemma 4 12B QAT on an NVIDIA GB10
                │
                ├─► SQLite          accounts, chats, knowledge base, audit trail
                ├─► SearXNG         self-hosted metasearch, no third-party tracking
                ├─► Python helpers  document extraction and generation
                └─► LibreOffice     headless conversion to PDF
```

The model server listens on loopback only and is never exposed. The application itself also binds
to loopback and is published through a tunnel, so the only reachable surface is the
password-protected web app.

**Hardware.** An NVIDIA DGX Spark (GB10, 121 GB unified memory, CUDA 13) running the model with a
32k context window and ten parallel slots.

---

## Engineering notes

**No npm dependencies.** The server is written against the Node standard library alone: `http`,
`crypto`, `node:sqlite`, `child_process`. There is no `package.json`, no lockfile and no supply
chain to audit. For an institutional deployment that has to stay trustworthy for years, that
trade-off was worth more than the convenience of a framework.

**Streaming throughout.** Replies arrive over Server-Sent Events, with a stop control, a
reasoning panel that can be switched off, and live token statistics.

**Retrieval that admits what it does not know.** Knowledge base excerpts, web results and attached
documents are labelled separately in the prompt and ranked differently, and the assistant is
instructed to say when it is answering without a retrieved source instead of inventing a citation.

**Documents are generated, not described.** A request for a Word file produces a real `.docx`
through `python-docx`; spreadsheets carry live formulas through `openpyxl` rather than arithmetic
the model worked out, because a language model's arithmetic should never be trusted in a financial
document. PDFs are rendered from the Word file through headless LibreOffice, so both formats share
one layout engine.

**Access is enforced on the server.** The browser is told nothing about privilege levels; panels
appear only when the data behind them actually arrives.

---

## Security

- Passwords hashed with `scrypt` and a per-user random salt; email verification codes stored as
  hashes and compared in constant time
- Session cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` behind TLS
- Content-Security-Policy, HSTS, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`
  and `Permissions-Policy` on every response, including redirects
- Rate limits on sign-up, one-time codes and failed logins; a daily ceiling on web searches so one
  account cannot exhaust shared search engines for everyone
- Role-based access separating ordinary users from administrators
- Every parameterised query; no string-built SQL
- Scanned with Nikto against the origin: 7,997 requests, zero findings

---

## Stack

| Layer | Choice |
|---|---|
| Server | Node.js, standard library only |
| Database | SQLite through `node:sqlite` |
| Model serving | LM Studio, Gemma 4 12B QAT |
| Embeddings | `nomic-embed-text-v1.5` |
| Search | SearXNG, self-hosted |
| Documents | `python-docx`, `openpyxl`, `python-pptx`, `pdftotext`, LibreOffice |
| Front end | Vanilla HTML, CSS and JavaScript, no build step |
| Process management | systemd user units |

---

## Running it

The application expects a `.env` file beside `server.js`, an LM Studio instance on the local
machine, and a Python virtual environment holding `pypdf`, `python-docx`, `openpyxl` and
`python-pptx`. `credentials.json` holds the Google sign-in client configuration. None of those are
included here, for the obvious reason.

```bash
node server.js
```

The first administrator account is created on first run and must change its password at first
sign-in.

---

## Author

Built by **Abhirup Yadav** for the AI Committee of the Institute of Chartered Accountants of India.
