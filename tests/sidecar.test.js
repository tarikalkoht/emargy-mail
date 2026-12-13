import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

describe('Tauri Node sidecar JSON-RPC protocol', () => {
  it('initializes with a pre-unlocked vault key, handles project/template/rule RPCs, and shuts down cleanly', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'emargy-sidecar-'));
    const script = path.resolve('electron/sidecar.cjs');
    const child = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
    const rl = readline.createInterface({ input: child.stdout });
    const pending = new Map();
    let readyResolve;
    const ready = new Promise((resolve, reject) => {
      readyResolve = { resolve, reject };
    });

    rl.on('line', (line) => {
      const msg = JSON.parse(line);
      if (msg.type === 'ready') readyResolve.resolve();
      if (msg.type === 'init_error') readyResolve.reject(new Error(msg.error));
      if (msg.type === 'res' && pending.has(msg.id)) {
        const { resolve, reject } = pending.get(msg.id);
        pending.delete(msg.id);
        if (msg.ok) resolve(msg.result);
        else reject(new Error(msg.error));
      }
    });

    let seq = 1;
    const call = (channel, args = []) => new Promise((resolve, reject) => {
      const id = seq++;
      pending.set(id, { resolve, reject });
      child.stdin.write(`${JSON.stringify({ type: 'req', id, channel, args })}\n`);
    });

    try {
      const key = crypto.randomBytes(32).toString('base64');
      child.stdin.write(`${JSON.stringify({
        type: 'init',
        dataDir: dir,
        vaultKeyBase64: key,
        version: '0.13.0',
        isPackaged: false,
        store: false,
        portable: false,
      })}\n`);
      await ready;

      const s1 = await call('project:create', [{ name: 'Alpha', color: '#0f766e' }]);
      expect(s1.projects).toHaveLength(1);
      const id = s1.projects[0].id;

      const s2 = await call('project:update', [id, { name: 'Emargy Tauri', color: '#2d8cff' }]);
      expect(s2.projects[0].name).toBe('Emargy Tauri');

      const s3 = await call('template:save', [{ name: 'Quick reply', subject: 'Hello', html: '<p>Hi</p>' }]);
      expect(s3.templates).toHaveLength(1);

      const mcpStatus = await call('mcp:status', []);
      expect(mcpStatus.running).toBe(false);
      expect(mcpStatus.token.length).toBeGreaterThan(20);

      child.stdin.write(`${JSON.stringify({ type: 'shutdown' })}\n`);
      await new Promise((resolve) => child.once('exit', resolve));
    } finally {
      rl.close();
      try { child.kill(); } catch { /* exited */ }
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
