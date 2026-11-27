#!/usr/bin/env node
// Zero-dependency static file server for the browser client.
//   node serve.mjs [port]      then open http://localhost:8080/
// Also serves /bots-list.json (the .mjs files in bots/) for the seat picker.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.argv[2] || process.env.PORT || 8080);
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.css': 'text/css; charset=utf-8', '.md': 'text/plain; charset=utf-8' };

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.writeHead(302, { Location: '/play/' }); return res.end(); }
  if (url.pathname === '/bots-list.json') {
    const list = fs.readdirSync(path.join(root, 'bots')).filter((f) => f.endsWith('.mjs')).sort();
    res.writeHead(200, { 'Content-Type': types['.json'], 'Cache-Control': 'no-store' });
    return res.end(JSON.stringify(list));
  }
  let file = path.normalize(path.join(root, decodeURIComponent(url.pathname)));
  if (!file.startsWith(root)) { res.writeHead(403); return res.end('forbidden'); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}).listen(port, () => console.log(`maze-tanks: open http://localhost:${port}/`));
