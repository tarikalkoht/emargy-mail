# Architecture

This describes Emargy Mail as it is built today (**0.17.3**), and where it is heading.

## Design principles

1. **Local-first:** the app is fully useful without any cloud service of ours.
2. **Encrypted at rest:** nothing readable is written to disk; the vault key is held by the operating system.
3. **Human approval:** nothing is sent, and no AI or MCP output is sent, without the reader pressing a button.
4. **Account isolation:** a failing or slow account never blocks the others.
5. **Responsive with large mailboxes:** progressive header hydration, bodies on demand, bounded work per account.
6. **Standard protocols first:** IMAP/SMTP everywhere, provider APIs only where needed (Microsoft sign-in, Resend).

## Components

```
┌─────────────────────────── Tauri 2 (Rust) ───────────────────────────┐
│ WebView (React 19 + Vite)           Rust Shell (src-tauri/src/)      │
│  src/App.jsx, components/            ├ main.rs      window/tray/IPC  │
│  src/bridge.js (window.emargy) ─────▶├ vault_key.rs OS DPAPI/keyring │
│                                      └ sidecar.rs   JSON-RPC stdin   │
│                                            │                         │
│                                            ▼                         │
│                                     Node.js Sidecar (electron/)      │
│                                      └▶ sidecar.cjs ─▶ api.cjs       │
│                                         ├ sync.cjs       IMAP/IDLE   │
│                                         ├ outbox.cjs     SMTP/merge  │
│                                         ├ resend.cjs     Resend API  │
│                                         ├ rules.cjs      mail rules  │
│                                         ├ calendar.cjs   .ics invites│
│                                         ├ contactsTransfer.cjs       │
│                                         ├ backup.cjs     scrypt+GCM  │
│                                         ├ reminders.cjs  snooze      │
│                                         ├ ai.cjs         AI providers│
│                                         ├ mcp.cjs        local MCP   │
│                                         └ db.cjs ──────▶ vault.cjs   │
└──────────────────────────────────────────────────────────────────────┘
```

### Desktop shell: Tauri 2 (Rust)

- `src-tauri/src/main.rs` manages the native window, native Windows dark/light titlebar sync, system tray, single-instance lock, notifications, and Tauri IPC commands.
- `src-tauri/src/vault_key.rs` protects the 32-byte AES-256-GCM vault key using Windows DPAPI (`vault.dpapi.key`) or the OS keyring on Linux. On first launch after upgrading from v0.12 Electron, it transparently decrypts Electron's `vault.key` (via Chromium `Local State` + DPAPI), re-wraps it with native DPAPI, and keeps `vault.key` untouched as a read-only backup — zero data loss and zero re-login.
- `src-tauri/src/sidecar.rs` spawns the bundled Node.js sidecar (`binaries/emargy-node` running `electron/sidecar.cjs`), passes the vault key over stdin (never via command-line args or env vars), and bridges JSON-RPC requests/events between the WebView and the mail core.
- `electron/main.cjs` and `electron/preload.cjs` remain available as a development/fallback Electron shell sharing the exact same `electron/api.cjs` core.

### Interface: React 19 + Vite

- `src/bridge.js` exposes a unified `window.emargy` API over either Tauri `invoke`/events or Electron IPC so UI components are shell-agnostic.
- `src/App.jsx` coordinates the views (mail, drafts, outbox, reminders, contacts, settings, activity); `src/components/` provides the sidebar, message list, thread view, rich composer (`RichEditor.jsx`), bulk mail merge (`BulkComposer.jsx`), Signature Studio (`SignatureEditor.jsx`), AI panel (`AiPanel.jsx`), and Settings (`SettingsView.jsx`).
- `src/i18n.js` provides English and Arabic with Arabic plural forms and full RTL layout support.
- Emails render in a sandboxed `iframe` with no same-origin access (`src/emailHtml.js` + `src/frameReporter.js`). Scripts are stripped and blocked, remote images load only after the reader trusts the sender, and link clicks are forwarded to a safe in-app confirmation modal before opening externally.

### Mail core: Node.js sidecar (`electron/`)

| File | Role |
|---|---|
| `sidecar.cjs` | Line-delimited JSON-RPC transport between the Tauri Rust shell and `api.cjs`. |
| `api.cjs` | The single entry point the interface calls; validates every input. |
| `sync.cjs` | One worker and one IMAP connection per account (`imapflow`), at most 3 syncing at once. Discovers folders, fetches headers first, prefetches recent bodies, loads older mail and searches the server on demand. Keeps the inbox selected so **IMAP IDLE** delivers new mail immediately; a 5-minute round is the safety net. Reconnects with back-off. |
| `outbox.cjs` | Durable, encrypted outbox: undo window, **send later**, paced **bulk mail merge**, retries with back-off (1 min to 3 h), copy to Sent. |
| `resend.cjs` | Accounts on Resend via its HTTP API instead of IMAP/SMTP. |
| `oauth.cjs` | Sign in with Microsoft (OAuth 2.0 + PKCE in the system browser), XOAUTH2, token refresh. |
| `mail.cjs` | Building and parsing MIME (`nodemailer`, `mailparser`), DNS server auto-detection. |
| `core.cjs`, `dkim.cjs`, `categorize.cjs` | Trust verdicts (server spam flags, authentication results, DKIM via `mailauth`), inbox tabs. |
| `rules.cjs` | User-defined mail rules (match sender, recipient, or subject → move, mark read, flag, archive, trash, or set tab). |
| `calendar.cjs` | Parses `.ics` meeting invitations and builds accept / decline / tentative replies. |
| `contactsTransfer.cjs` | CSV and vCard (`.vcf`) import and export for per-project contacts. |
| `backup.cjs` | Portable passphrase-encrypted backup and restore (`scrypt` + `AES-256-GCM`), optionally excluding credentials. |
| `reminders.cjs` | Follow-up reminders (no reply after N days) and snooze; checks once a minute. |
| `importance.cjs`, `ai.cjs` | Optional assistant supporting Claude Code, Codex, Gemini API, OpenAI API, and local Ollama. Text is sent only when requested. |
| `mcp.cjs` | Optional local Model Context Protocol server bound strictly to `127.0.0.1` with a per-install Bearer token. Supports read/search and draft creation only — **never sends email** — and logs every call to the audit log. |
| `phones.cjs` | Paired phones: listens on the local network only while pairing or while a phone is linked, moves accounts after both people confirm the same number, and keeps projects, signatures, templates, rules, reminders and contacts the same. Helpers: `phoneCrypto.cjs`, `phoneItems.cjs`, `qr.cjs`. Protocol: [phone-link.md](phone-link.md). |
| `notify.cjs` | Notification rules: Primary-only default, important-only mode, quiet hours, muted projects, grouping. |
| `updater.cjs` | Updates from GitHub Releases, accepted only with the maintainer's Ed25519 signature and exact size + SHA-256. The Store copy updates through the Microsoft Store. |

### Local data and performance

- **SQLite** via Node's built-in `node:sqlite`, in WAL mode with `secure_delete`.
- **Vault (`vault.cjs`):** a random 256-bit key encrypts headers, bodies, drafts, outbox, credentials, contacts, reminders, and the audit log with `AES-256-GCM`. Conversation keys and sender rules are keyed by an HMAC fingerprint, never plaintext addresses.
- **Progressive header hydration & FTS5:** recent headers hydrate immediately at startup so the app opens without blocking, while remaining headers hydrate progressively in the background. Encrypted SQLite **FTS5** powers fast Arabic-aware local search alongside in-memory sorted views (benchmarked with `scripts/bench-mailbox.cjs`: 100,000 messages open "All inboxes" in ~32 ms and other views in 3–15 ms).
- **Bodies:** full messages are kept for 90 days by default (30, 90, 365, or all); older ones keep their header and preview and re-fetch on demand. Starred and Resend mail is kept. "Free up space" compacts the database.
- **Audit log (Activity page):** records sends, deletions, account/storage changes, reminders, snoozes, backups, and MCP tool invocations.

## Synchronization policy

- Folder list and headers first, then recent bodies (40 per round, under 5 MB each).
- Older mail and server search only when the reader asks.
- Local changes (read, flag, move, delete, Not Spam / Move to Junk) apply immediately in the UI and sync to the server in the background.
- Sending (including Bulk Mail Merge) goes through the durable outbox, so a network failure never loses an approved message.

## Packaging and testing

- **Tauri 2 bundler:** Windows NSIS installer, Linux AppImage and `.deb`, plus `scripts/build-store-appx.cjs` for the Microsoft Store `.appx` package (~70% smaller than the previous Electron bundle).
- **Tests:**
  - `npm test` — Vitest unit and integration tests against local IMAP/SMTP servers (`tests/`).
  - `npm run test:rust` — Cargo tests for Rust vault key protection and sidecar management (`src-tauri/`).
  - `npm run test:app` — End-to-end tests of the built application (`scripts/e2e-app.cjs`).
- **Releases:** GitHub Actions builds and tests releases (`.github/workflows/build.yml`); update manifests are signed locally with `scripts/sign-release.cjs`.

## Future direction

- Bring Tauri 2 builds, signing, and notarization to macOS.
- Gradually port selected sidecar responsibilities (such as search indexing or IMAP/SMTP workers) to Rust to reduce footprint further while keeping the same encrypted SQLite format.

## Reference projects

Thunderbird (protocol behavior), Mailspring (per-account sync isolation), and Tauri-based clients are design references only; any code reuse must be checked for license compatibility.
