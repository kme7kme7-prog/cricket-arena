'use strict';
// Minimal static server for eyeballing the restored frontend.
//
// It deliberately does NOT implement /api/*: the real backend was the Python
// arena_local.py that was lost with the wipe. The purpose here is only to
// confirm the pages parse, the stylesheet cascade resolves, and the scripts
// load in the documented order without throwing.
const http = require('http');
const fs = require('fs');
const path = require('path');

const root = process.argv[2] || path.join(__dirname, 'web');
const port = Number(process.argv[3] || 8099);

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.join(root, rel);

  // /classic/web/* must resolve to web/classic/web/*
  // The classic page fetches /generals/roster.json and /generals/bots/*.js.
  // In production those live under web/classic, so mirror that mapping here.
  const runtime = rel.startsWith('/generals/') ? rel.slice('/generals'.length) : rel;
  const candidates = [
    file,
    path.join(root, 'classic', runtime),
    path.join(root, 'classic', 'web', runtime),
    path.join(root, 'classic', rel),
    path.join(root, 'classic', 'web', rel),
  ];

  for (const c of candidates) {
    let stat;
    try {
      stat = fs.statSync(c);
    } catch {
      continue;
    }
    if (stat.isDirectory()) continue;
    let body = fs.readFileSync(c);
    // A tiny stand-in for the lost backend so the page can boot: /api/* returns
    // an explicit "backend not restored" payload instead of a network error.
    if (rel === '/api/bots') body = Buffer.from(JSON.stringify({ bots: [] }));
    res.writeHead(200, { 'Content-Type': types[path.extname(c)] || 'application/octet-stream' });
    res.end(body);
    return;
  }

  // Serve the locally generated replay so the viewer has real data to draw.
  if (rel === '/api/demo') {
    const p = path.join(__dirname, '..', '_verify', 'replay-sample.json');
    if (fs.existsSync(p)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(fs.readFileSync(p));
      return;
    }
  }

  if (rel === '/api/ffa/replay') {
    const p = path.join(__dirname, '..', '_verify', 'replay-ffa.json');
    if (fs.existsSync(p)) {
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(fs.readFileSync(p));
      return;
    }
  }

  if (rel.startsWith('/api/')) {
    res.writeHead(501, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: '本地后端尚未恢复（arena_local.py 已随删库丢失）' }));
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('404 ' + rel);
});

server.listen(port, '127.0.0.1', () => {
  console.log('serving ' + root + ' on http://127.0.0.1:' + port + '/');
});
