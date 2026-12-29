# Emargy Mail

**Emargy Mail** is an open-source, local-first desktop email client for people and teams who manage many projects and many mailboxes.

**إيمارجي ميل** عميل بريد إلكتروني مفتوح المصدر، يحفظ بريدك على جهازك أولاً، ومصمم لإدارة عدة مشاريع وعدة حسابات بريد من مكان واحد.

> **Status:** in active use, version **0.17.0**. Built with **Tauri 2 (Rust)**, **Node.js**, and **React 19**.
> Windows (NSIS installer and Microsoft Store) and Linux (AppImage, deb); legacy Electron shell retained for development and cross-platform builds.
>
> **الحالة:** قيد الاستخدام الفعلي، الإصدار **0.17.0**. مبني بـ **Tauri 2 (Rust)** و**Node.js** و**React 19**، ويعمل على ويندوز (مثبّت ومتجر مايكروسوفت) ولينكس.

## What it does | ماذا يفعل

**Projects, accounts and contacts**
- Group mailboxes into projects (one per client or business), each with its own unified inbox, plus one inbox for everything.
- Rename, recolor, and reorder projects and accounts; give each account a picture; every message shows which project and address received it.
- Per-project **Contacts** page: save people from your mail, and import or export **CSV** and **vCard (.vcf)** files.

**Reading, writing and workflows**
- Conversations, inbox tabs (primary, promotions, social, updates), drafts, and inline **PDF and image attachment previews**.
- Rich editor with pasted images, spell checking (Arabic and English), **reply templates**, undo send, **send later**, and a durable outbox with automatic retries.
- **Signature Studio** with Card Builder, Visual, and HTML modes — assign a signature to each email address directly.
- Safe **Bulk Mail Merge**: send personalized one-to-one messages from your contacts or CSV list through the Outbox at a controlled pace.
- **Meeting invitations (`.ics`)**: view event details and accept, decline, or answer tentative inside the app.
- **Mail rules**: automatically sort incoming mail by sender, recipient, or subject.
- **Follow-up reminders** ("remind me if nobody replies in N days"), **snooze**, print / Save as PDF, and one-click **unsubscribe** from newsletters.
- Fast startup with progressive header hydration, encrypted **SQLite FTS5** Arabic-aware local search (hamza forms, taa marbuta, diacritics…), and on-demand server search.

**Privacy and safety**
- Everything stored on the device is encrypted (**AES-256-GCM**); the vault key is protected by the operating system (Windows DPAPI / OS keyring), with automatic migration from v0.12 Electron installs.
- Portable **encrypted backup and restore** (`scrypt` + AES-256-GCM) protected by your own passphrase.
- Remote images blocked by default; emails render in a sandboxed frame with safe link confirmation before opening external URLs.
- Spam, suspicious, and verified-sender badges (server verdicts and DKIM/SPF/DMARC checks).
- **Phone pairing** (for the coming Android app) works directly over your local network, end-to-end encrypted and confirmed on both screens; nothing passes through a server ([protocol](docs/phone-link.md)).
- Updates are signed by the maintainer (Ed25519 + SHA-256) and verified before installation.

**Notifications, assistant and MCP**
- Gmail-style Primary-only default notifications, important-only mode, quiet hours, per-project mute, taskbar badge, and system tray.
- Optional AI assistant (translate, summarize, suggest a reply, improve a draft, flag important mail) via **Claude Code**, **Codex**, your own **Gemini** or **OpenAI** API key, or a local **Ollama** model — nothing is sent without your action.
- Optional **local MCP server** (`127.0.0.1`, Bearer token) so AI agents on your machine can search mail and prepare drafts — they can **never** send email.

**Arabic and English** interfaces, full right-to-left (RTL) layout, light and dark themes synced with the native window title bar.

## Accounts | الحسابات

| Provider | How it connects |
|---|---|
| Any IMAP/SMTP host (cPanel, Plesk, hosting companies) | Password; servers auto-detected from DNS |
| Gmail / Google Workspace | App password (IMAP/SMTP) |
| Outlook, Hotmail, Live, Microsoft 365 | Sign in with Microsoft (OAuth 2.0 + PKCE) |
| Zoho Mail | App password (IMAP/SMTP) |
| Resend | API key (sending, and receiving where enabled) |

## Build and run | التشغيل والبناء

Requires **Node.js 22.5+** (for the built-in `node:sqlite` module) and the **Rust toolchain** (for Tauri 2).

```bash
npm ci
npm run dev          # run the Tauri 2 desktop app with live reload
npm run dev:electron # run using the Electron fallback shell
npm test             # JS unit and integration tests (local test mail servers)
npm run test:rust    # Rust unit tests (vault key & sidecar)
npm run test:app     # end-to-end test of the built app
npm run dist:win     # run tests, build NSIS installer and Microsoft Store .appx
npm run dist:linux   # run tests and build AppImage + deb
```

Releases are built on GitHub Actions and signed locally with `scripts/sign-release.cjs`; see `.github/workflows/build.yml`.

## Documents

- [Architecture](docs/ARCHITECTURE.md): how Emargy Mail is built (Tauri 2 shell, Node.js sidecar, encrypted vault, MCP)
- [Roadmap](ROADMAP.md): what is shipped and what is next
- [Security](SECURITY.md) · [Privacy](PRIVACY.md) · [Contributing](CONTRIBUTING.md)

## License

[GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only).
