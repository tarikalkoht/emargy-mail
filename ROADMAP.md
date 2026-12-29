# Roadmap

✅ done · 🔶 partly done · ⬜ not started

## Done (up to 0.17.0)

**Foundation and desktop app**
- ✅ **Tauri 2 desktop shell** with Node.js sidecar (~70% smaller download, fast async startup, seamless automatic vault migration from v0.12 Electron).
- ✅ Projects, accounts, folders, a unified inbox per project and for everything; rename, recolor, and reorder projects and accounts; account pictures.
- ✅ Generic IMAP/SMTP with server auto-detection; Gmail, Zoho and others by app password; Sign in with Microsoft (OAuth 2.0 + PKCE); Resend.
- ✅ Conversations, inbox tabs, inline PDF & image attachment previews, drafts, rich editor, undo send.
- ✅ **Signature Studio** (Card Builder, Visual, and HTML modes) with per-email-address assignment.
- ✅ **Reply templates** (canned replies) insertable from the composer.
- ✅ **Contacts** per project with **CSV and vCard (`.vcf`)** import and export.
- ✅ Safe **Bulk Mail Merge**: personalized one-to-one emails queued through the Outbox at a controlled pace.
- ✅ **Meeting invitations (`.ics`)**: view event details and accept, decline, or respond tentative.
- ✅ **Mail rules**: sort incoming mail by sender, recipient, or subject, plus per-sender spam and tab overrides.
- ✅ **Download a message** to the computer as a standard `.eml` file, attachments included.
- ✅ Spell checking while typing (Arabic and English), printing a message (or Save as PDF), one-click unsubscribe from newsletters.
- ✅ Encrypted local storage (`AES-256-GCM`) with OS-protected key; body-cache retention and "Free up space".
- ✅ Portable **encrypted backup and restore** (`scrypt` + AES-256-GCM) with your own passphrase.
- ✅ IMAP IDLE on the inbox; older mail and server search on demand.
- ✅ Encrypted **SQLite FTS5** Arabic-aware search on the device, progressive header hydration for fast startup, and on-demand server search.
- ✅ Arabic and English, full RTL layout, light and dark themes with native Windows titlebar sync.

**Reliability and everyday tools**
- ✅ Durable outbox with retries; **send later**.
- ✅ **Follow-up reminders** (no reply after N days) and **snooze**, with a Reminders page.
- ✅ Notifications: Primary-only default, important-only mode, quiet hours, per-project mute, taskbar badge, tray.
- ✅ Spam / suspicious / verified-sender badges; safe in-app link confirmation modal; remote image blocking with per-sender trust.
- ✅ Signed automatic updates (Ed25519 + SHA-256); Windows NSIS installer and Microsoft Store `.appx`; Linux AppImage and `.deb`.
- ✅ Large mailboxes benchmarked (`scripts/bench-mailbox.cjs`): 100k messages, every view under ~35 ms.

**Phone**
- ✅ **Pair a phone** on the local network, with no server in between: move accounts to it and keep projects, signatures, templates, rules, reminders and contacts the same on both ([protocol](docs/phone-link.md)). The Android app is coming.

**Assistant and local automation**
- ✅ Translate, summarize, suggest a reply, improve a draft, flag important mail — via **Claude Code**, **Codex**, **Gemini**, **OpenAI**, or local **Ollama**.
- ✅ **Local permissioned MCP server** (`127.0.0.1`, Bearer token) for AI agents to search mail and create drafts (never sends); every action audited.
- ✅ Nothing sent without explicit human approval; encrypted activity log.

## Next

1. ⬜ **macOS Tauri build, signing, and notarization** (once Apple developer certificates are configured).
2. ⬜ **Code signing** for the direct-download Windows installer (Azure Artifact Signing), so SmartScreen stops warning. The Microsoft Store package is already trusted.
3. ⬜ **Gmail and Zoho sign-in with OAuth 2.0** instead of app passwords.
4. 🔶 **Gmail inbox tabs:** implemented, needs broader real-world validation across Gmail accounts.
5. 🔶 **Assistant:** detect tasks and dates in mail; suggest follow-ups automatically.
6. ⬜ **Gradual Rust migration:** move performance-sensitive mail core pieces from the Node.js sidecar into Rust over time to shrink the bundle even further.

## Later

- Encrypted multi-device synchronization (optional; the app stays fully local without it).
- Team roles and shared projects.
- Android and iOS clients.
