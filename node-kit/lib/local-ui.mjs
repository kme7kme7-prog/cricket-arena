// 本地 HUD HTTP + SSE 服务。只绑定 127.0.0.1，不把控制面暴露到 LAN/Radmin。

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const UI_FILE = path.join(HERE, '..', 'ui', 'index.html');

function readBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(new Error('请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function json(res, status, body) {
  const text = JSON.stringify(body, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

function isLoopbackAddress(address) {
  const value = String(address || '').trim().toLowerCase();
  return value === '::1' || value === 'localhost' || value.startsWith('127.') || value.startsWith('::ffff:127.');
}

function openPathInShell(target) {
  if (process.platform === 'win32') {
    const child = spawn('explorer.exe', [target], {detached: true, stdio: 'ignore'});
    child.unref();
  } else if (process.platform === 'darwin') {
    const child = spawn('open', [target], {detached: true, stdio: 'ignore'});
    child.unref();
  } else {
    const child = spawn('xdg-open', [target], {detached: true, stdio: 'ignore'});
    child.unref();
  }
}

export class LocalUiServer {
  constructor({agent, port = 18810, host = '127.0.0.1'} = {}) {
    this.agent = agent;
    this.port = port;
    this.host = host;
    this.server = null;
    this.clients = new Set();
    this.startedAt = null;
    this._forward = (payload) => this.broadcast(payload);
  }

  async start() {
    if (this.server) return this;
    this.server = http.createServer((req, res) => this.handle(req, res));
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, () => {
        this.server.off('error', reject);
        resolve();
      });
    });
    this.startedAt = new Date().toISOString();
    this.agent.on('ui-event', this._forward);
    return this;
  }

  async stop() {
    this.agent.off('ui-event', this._forward);
    for (const res of [...this.clients]) {
      try { res.end(); } catch {}
    }
    this.clients.clear();
    if (!this.server) return;
    const server = this.server;
    const closed = new Promise((resolve) => server.close(resolve));
    server.closeIdleConnections?.();
    await closed;
    this.server = null;
  }

  broadcast(payload) {
    const data = `data: ${JSON.stringify(payload)}\n\n`;
    for (const res of [...this.clients]) {
      try { res.write(data); } catch { this.clients.delete(res); }
    }
  }

  sendSseState(res) {
    res.write(`data: ${JSON.stringify({type: 'state', data: this.agent.publicState()})}\n\n`);
  }

  async handle(req, res) {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const p = url.pathname;
      if (req.method === 'GET' && (p === '/' || p === '/ui' || p === '/ui/')) {
        const html = fs.readFileSync(UI_FILE);
        res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store'});
        res.end(html);
        return;
      }
      if (req.method === 'GET' && p === '/api/state') {
        json(res, 200, this.agent.publicState());
        return;
      }
      if (req.method === 'GET' && p === '/api/doctor') {
        json(res, 200, await this.agent.doctor());
        return;
      }
      if (req.method === 'GET' && p === '/api/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        });
        res.write(': cricket-node sse\n\n');
        this.clients.add(res);
        this.sendSseState(res);
        const ping = setInterval(() => {
          try { res.write(': ping\n\n'); } catch {}
        }, 15000);
        ping.unref?.();
        req.on('close', () => {
          clearInterval(ping);
          this.clients.delete(res);
        });
        return;
      }

      if (req.method === 'POST' && p.startsWith('/api/')) {
        const body = await readBody(req);
        const wantsShutdown = p === '/api/shutdown' || (p === '/api/control' && String(body.action || '') === 'shutdown');
        if (wantsShutdown && !isLoopbackAddress(req.socket.remoteAddress)) {
          json(res, 403, {ok: false, error: 'shutdown is loopback-only'});
          return;
        }
        const out = await this.action(p, body);
        json(res, 200, out);
        return;
      }

      json(res, 404, {ok: false, error: 'not found'});
    } catch (error) {
      if (!res.headersSent) json(res, 500, {ok: false, error: String((error && error.message) || error)});
      else try { res.end(); } catch {}
    }
  }

  async action(p, body) {
    const agent = this.agent;
    if (p === '/api/control') {
      const action = String(body.action || '');
      if (action === 'pause') return agent.setPaused(true);
      if (action === 'resume') return agent.setPaused(false);
      if (action === 'drain') return agent.setDraining(Boolean(body.active !== false));
      if (action === 'stop') return agent.emergencyStop(Boolean(body.active !== false));
      if (action === 'flush') return agent.flushOutbox({manual: true});
      if (action === 'reconnect') return agent.reconnectNow();
      if (action === 'shutdown') return agent.requestShutdown();
      if (action === 'setConcurrency') return agent.updateGovernor({maxConcurrency: Number(body.value ?? body.maxConcurrency ?? body.concurrency)});
      if (action === 'setTracks') return agent.updateConfig({tracks: Array.isArray(body.tracks) ? body.tracks : []}, {persist: true, reconnect: false});
      if (action === 'setGovernor') return agent.updateGovernor(body.patch && typeof body.patch === 'object' ? body.patch : body);
      if (action === 'abortTask') return {ok: agent.abortTask(String(body.taskId || ''))};
      return {ok: false, error: 'unknown control action'};
    }
    if (p === '/api/shutdown') return agent.requestShutdown();
    if (p === '/api/pause') return agent.setPaused(body.paused === undefined ? true : Boolean(body.paused));
    if (p === '/api/resume') return agent.setPaused(false);
    if (p === '/api/stop') return agent.emergencyStop(Boolean(body.active !== false));
    if (p === '/api/drain') return agent.setDraining(Boolean(body.active !== false));
    if (p === '/api/flush') return agent.flushOutbox({manual: true});
    if (p === '/api/reconnect') return agent.reconnectNow();
    if (p === '/api/test-hub') return agent.testHub();
    if (p === '/api/governor') return agent.updateGovernor(body);
    if (p === '/api/config') return agent.updateConfig(body, {persist: true, reconnect: true});
    if (p === '/api/open-logs') {
      openPathInShell(path.dirname(agent.config.logFile));
      return {ok: true};
    }
    if (p === '/api/abort-task') return {ok: agent.abortTask(String(body.taskId || ''))};
    return {ok: false, error: 'unknown action'};
  }
}
