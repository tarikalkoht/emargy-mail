/**
 * Permissioned local MCP (Model Context Protocol) server for Emargy Mail.
 *
 * - Binds strictly to 127.0.0.1 (loopback only).
 * - Requires a random per-install Bearer token stored in the encrypted vault.
 * - Exposes read/search tools and optional draft creation.
 * - NEVER sends email: sending always requires the reader inside Emargy Mail.
 * - Records every tool invocation in the local encrypted audit log.
 */
const crypto = require('node:crypto');
const http = require('node:http');

const DEFAULT_PORT = 37421;
const MAX_BODY = 256 * 1024;

function jsonResponse(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) { req.destroy(); reject(new Error('Request too large.')); return; }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function timingSafeBearer(header, expected) {
  if (!header || !expected) return false;
  const match = String(header).match(/^Bearer\s+(.+)$/i);
  if (!match) return false;
  const given = Buffer.from(match[1].trim(), 'utf8');
  const want = Buffer.from(expected, 'utf8');
  return given.length === want.length && crypto.timingSafeEqual(given, want);
}

class LocalMcpServer {
  constructor({ db, api, port = DEFAULT_PORT }) {
    this.db = db;
    this.api = api;
    this.preferredPort = port;
    this.server = null;
    this.actualPort = null;
    this.lastError = null;
  }

  ensureToken() {
    let token = this.db.getSecret('mcpToken');
    if (!token) {
      token = crypto.randomBytes(24).toString('base64url');
      this.db.setSecret('mcpToken', token);
    }
    return token;
  }

  rotateToken() {
    const token = crypto.randomBytes(24).toString('base64url');
    this.db.setSecret('mcpToken', token);
    this.db.audit('mcp.token_rotated', {});
    return this.status();
  }

  status() {
    const settings = this.api.state().settings;
    const token = this.ensureToken();
    const port = this.actualPort || this.preferredPort;
    return {
      running: Boolean(this.server && this.actualPort),
      enabled: Boolean(settings.mcpEnabled),
      allowDrafts: settings.mcpAllowDrafts !== false,
      url: `http://127.0.0.1:${port}/mcp`,
      port,
      token,
      error: this.lastError,
    };
  }

  tools() {
    const allowDrafts = this.api.state().settings.mcpAllowDrafts !== false;
    const list = [
      {
        name: 'list_projects',
        description: 'List Emargy Mail projects and email accounts (without credentials).',
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
      },
      {
        name: 'search_mail',
        description: 'Search local mail headers across projects and accounts.',
        inputSchema: {
          type: 'object',
          properties: {
            query: { type: 'string', description: 'Search words (Arabic or English).' },
            projectId: { type: 'string', description: 'Project id or "all".' },
            accountId: { type: 'string', description: 'Account id or "all".' },
            folderRole: { type: 'string', enum: ['inbox', 'sent', 'archive', 'drafts', 'any'] },
            filter: { type: 'string', enum: ['all', 'unread', 'important', 'flagged', 'attachments'] },
            limit: { type: 'number', minimum: 1, maximum: 50 },
          },
          additionalProperties: false,
        },
      },
      {
        name: 'read_thread',
        description: 'Read the messages in a conversation by messageId (plain text only, never triggers remote images).',
        inputSchema: {
          type: 'object',
          properties: { messageId: { type: 'string', description: 'A message id returned by search_mail.' } },
          required: ['messageId'],
          additionalProperties: false,
        },
      },
    ];
    if (allowDrafts) {
      list.push({
        name: 'create_draft',
        description: 'Save a draft email in Emargy Mail for the user to review and send manually. Never sends automatically.',
        inputSchema: {
          type: 'object',
          properties: {
            accountId: { type: 'string', description: 'Sender account id from list_projects.' },
            to: { type: 'string', description: 'Recipient email addresses.' },
            cc: { type: 'string', description: 'Optional CC addresses.' },
            subject: { type: 'string', description: 'Email subject.' },
            body: { type: 'string', description: 'Plain text email body.' },
          },
          required: ['accountId', 'to', 'subject', 'body'],
          additionalProperties: false,
        },
      });
    }
    return list;
  }

  async callTool(name, args = {}) {
    const state = this.api.state();
    if (name === 'list_projects') {
      this.db.audit('mcp.tool', { tool: name });
      return {
        projects: state.projects.map((p) => ({ id: p.id, name: p.name, color: p.color })),
        accounts: state.accounts.map((a) => ({ id: a.id, projectId: a.projectId, email: a.email, displayName: a.displayName })),
      };
    }
    if (name === 'search_mail') {
      const limit = Math.min(50, Math.max(1, Number(args.limit) || 20));
      const result = this.api.listMessages({
        query: String(args.query || ''),
        projectId: args.projectId || 'all',
        accountId: args.accountId || 'all',
        folderRole: args.folderRole || 'inbox',
        filter: args.filter || 'all',
        limit,
        threaded: true,
      });
      this.db.audit('mcp.tool', { tool: name, query: String(args.query || '').slice(0, 80), hits: result.messages.length });
      return {
        total: result.total,
        messages: result.messages.map((m) => ({
          id: m.id,
          projectId: m.projectId,
          accountId: m.accountId,
          subject: m.subject,
          from: m.from,
          to: m.to,
          date: m.date,
          read: m.read,
          flagged: m.flagged,
          preview: m.preview,
          folderRole: m.folderRole,
        })),
      };
    }
    if (name === 'read_thread') {
      const messageId = String(args.messageId || '');
      if (!messageId) throw new Error('messageId is required.');
      const thread = await this.api.openThread(messageId);
      this.db.audit('mcp.tool', { tool: name, messageId, count: thread.messages.length });
      return {
        messages: thread.messages.map((m) => ({
          id: m.id,
          from: m.content.from,
          to: m.content.to,
          cc: m.content.cc,
          date: m.content.date,
          subject: m.content.subject,
          text: String(m.content.text || '').slice(0, 20_000),
          attachments: (m.content.attachments || []).map((a) => ({ filename: a.filename, size: a.size })),
          invite: m.content.invite || null,
        })),
      };
    }
    if (name === 'create_draft') {
      if (state.settings.mcpAllowDrafts === false) throw new Error('Draft creation is disabled in Emargy Mail MCP settings.');
      const body = String(args.body || '').slice(0, 50_000);
      const html = body
        .split(/\r?\n\r?\n/)
        .map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>')}</p>`)
        .join('');
      const saved = this.api.saveDraft({
        accountId: String(args.accountId || ''),
        to: String(args.to || ''),
        cc: String(args.cc || ''),
        subject: String(args.subject || ''),
        body,
        html,
      });
      this.db.audit('mcp.tool', { tool: name, draftId: saved.draft.id, to: String(args.to || '').slice(0, 120) });
      return {
        draftId: saved.draft.id,
        note: 'Draft saved in Emargy Mail. The user must review and click Send inside Emargy Mail.',
      };
    }
    throw new Error(`Unknown tool: ${name}`);
  }

  async handleRpc(req, res) {
    if (req.method !== 'POST' || !req.url?.startsWith('/mcp')) {
      return jsonResponse(res, 404, { error: 'Not found' });
    }
    if (!timingSafeBearer(req.headers.authorization, this.ensureToken())) {
      return jsonResponse(res, 401, { error: 'Unauthorized' });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (error) {
      return jsonResponse(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: error.message } });
    }
    const { id = null, method, params = {} } = body || {};
    if (method === 'notifications/initialized') {
      res.writeHead(202);
      return res.end();
    }
    try {
      if (method === 'ping') return jsonResponse(res, 200, { jsonrpc: '2.0', id, result: {} });
      if (method === 'initialize') {
        return jsonResponse(res, 200, {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'emargy-mail', version: '0.13.0' },
          },
        });
      }
      if (method === 'tools/list') {
        return jsonResponse(res, 200, { jsonrpc: '2.0', id, result: { tools: this.tools() } });
      }
      if (method === 'tools/call') {
        const result = await this.callTool(params.name, params.arguments || {});
        return jsonResponse(res, 200, {
          jsonrpc: '2.0',
          id,
          result: { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] },
        });
      }
      return jsonResponse(res, 200, { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
    } catch (error) {
      return jsonResponse(res, 200, { jsonrpc: '2.0', id, error: { code: -32000, message: error.message } });
    }
  }

  async start() {
    if (this.server) return this.status();
    this.lastError = null;
    this.ensureToken();
    const listenOn = (port) => new Promise((resolve, reject) => {
      const server = http.createServer((req, res) => this.handleRpc(req, res));
      server.once('error', reject);
      server.listen(port, '127.0.0.1', () => {
        server.removeAllListeners('error');
        resolve(server);
      });
    });
    try {
      this.server = await listenOn(this.preferredPort).catch(() => listenOn(0));
      this.actualPort = this.server.address().port;
      this.db.audit('mcp.started', { port: this.actualPort });
    } catch (error) {
      this.lastError = error.message;
      this.server = null;
      this.actualPort = null;
    }
    return this.status();
  }

  async stop() {
    const server = this.server;
    this.server = null;
    this.actualPort = null;
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    return this.status();
  }

  async syncWithSettings() {
    const enabled = Boolean(this.api.state().settings.mcpEnabled);
    return enabled ? this.start() : this.stop();
  }
}

module.exports = { LocalMcpServer, DEFAULT_PORT };
