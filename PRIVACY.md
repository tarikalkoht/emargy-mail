# Emargy Mail privacy policy

Last updated: December 29, 2026

Emargy Mail is a desktop email app made by Emargy LLC (Sheridan, Wyoming, United States). This policy explains what the app does with your information.

The Android app has its own policy: [PRIVACY-ANDROID.md](PRIVACY-ANDROID.md).

**In short:** Emargy LLC does not collect, receive or store your email, your passwords or anything else from the app. Your mail stays on your computer and with the email providers you connect.

## What stays on your computer

- **Your mail and contacts.** The app downloads your messages, folders, contacts and attachments from your email provider. It stores them in an encrypted local database on your computer so you can read them offline.
- **Passwords, API keys and sign-in tokens.** These are encrypted with AES-256-GCM. The encryption key is protected by your operating system (Windows DPAPI or your Linux keyring), so only your OS user account can open it.
- **Settings and backups.** Your signatures, templates, mail rules, projects and preferences stay on your computer. Optional backups are encrypted locally with a passphrase you choose (`scrypt` + AES-256-GCM) and saved wherever you choose.

The app has no Emargy account and no Emargy server. Emargy LLC cannot see your data.

## Who the app talks to

The app connects only to these services, and only to do what you asked:

- **Your email providers.** The app connects to the mail servers you set up (IMAP to read and SMTP to send, or the Resend API if you add a Resend account), using encrypted connections. Examples are Gmail, Outlook.com or Microsoft 365, Zoho, or your own hosting.
- **Microsoft sign-in.** This is used only when you add an Outlook, Hotmail, Live or Microsoft 365 account with "Sign in with Microsoft". You sign in on Microsoft's own page in your browser. The app receives a token that it uses for mail access only.
- **DNS lookups.** When you add an account, the app looks up public DNS records to find your mail servers. When it checks a sender's DKIM signature, it looks up that domain's public key.
- **Newsletter senders, when you press Unsubscribe.** The app sends the unsubscribe request the newsletter asked for: a one-click request to the sender's own web address, a short email to its unsubscribe address, or its page opened in your browser. Nothing happens until you press the button and confirm.
- **Spelling dictionaries (Linux only).** On Windows and macOS the app uses the spell checker built into the system. On Linux, the spell checker may download its English and Arabic dictionaries once from Google's dictionary servers; no text you type is sent.
- **Your own phone, if you pair one.** The two devices talk directly over your local network, end-to-end encrypted, and never through a server. Pairing needs a one-time code and the same number confirmed on both screens. The accounts you choose, with their passwords, move to that phone; after that, projects, signatures, templates, rules, reminders and contacts stay the same on both. Microsoft sign-ins are never copied. The app listens on your network only while you are pairing or a phone is paired, and you can unpair at any time in Settings.
- **GitHub.** The copy downloaded from our website checks GitHub Releases for a signed update. The Microsoft Store copy does not do this; the Store updates it.

## The assistant and local MCP server (optional)

The assistant can translate, summarize, improve or draft replies, and flag important mail. It is off until you configure and use it. You choose the provider:

- **Claude Code or Codex CLI** installed on your computer under your own subscription.
- **Google Gemini or OpenAI API** using your own API key.
- **Local Ollama** running on your own computer (no text leaves your device).

For cloud providers:
- Text is sent only when you press an assistant button (or, if you turn on important-mail alerts, the sender, subject and a short preview of recent messages).
- That text goes directly to the provider you chose under your own account and their privacy terms. Emargy LLC never receives it.

The optional **local MCP server** binds strictly to `127.0.0.1` (your computer only) and requires a local Bearer token. It allows AI agents you authorize on your computer to search mail and create drafts; it can never send email, and every call is recorded in your local Activity log.

## Images, links and tracking

Remote images in emails are blocked by default. This stops senders from knowing when you open a message. You can load them for a message or sender you trust. Links inside messages open only after you confirm them.

The app contains no analytics, no advertising and no tracking.

## Your control

- To remove an account, delete it in Settings. Its local mail and saved sign-in are removed.
- To remove everything, uninstall the app.

## Children

Emargy Mail is a general productivity app. It is not directed at children.

## Changes

If this policy changes, we update this page and the date at the top.

## Contact

Emargy LLC, 30 N Gould St Ste N, Sheridan, WY 82801, United States. Email: info@emargy.com
