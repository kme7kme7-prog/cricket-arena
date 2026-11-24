#!/usr/bin/env node
'use strict';

// 编码守卫：扫描整个仓库，抓两类客观损坏信号。
//   1. 非 UTF-8 字节（GBK 或混合编码的文件）
//   2. 文本里已经掺入的 U+FFFD 替换符（往返损坏的残留)
// 2026-11-24 两次文本损坏事故后设立。退出码 0=干净，1=有发现。
// 输出刻意全用 ASCII，避免守卫自己被控制台编码影响。

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
// _rebuild 是证据链，可能合法保留原始字节流，不扫不改；
// artifacts 是运行产物；.practice / submissions 是本地练习与交卷快照。
const SKIP_DIRS = new Set(['.git', 'node_modules', '.practice', 'submissions', 'artifacts', '_rebuild']);
const EXTS = new Set(['.js', '.cjs', '.mjs', '.json', '.md', '.css', '.html', '.txt', '.py', '.sh', '.cmd']);
const MAX_BYTES = 5 * 1024 * 1024;

const decoder = new TextDecoder('utf-8', {fatal: true});

let scanned = 0;
const findings = [];

function walk(dir) {
  const entries = fs.readdirSync(dir, {withFileTypes: true});
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full);
      continue;
    }
    if (!EXTS.has(path.extname(entry.name).toLowerCase())) continue;
    const stat = fs.statSync(full);
    if (stat.size > MAX_BYTES) continue;
    const bytes = fs.readFileSync(full);
    let text;
    try {
      text = decoder.decode(bytes);
    } catch {
      findings.push(`invalid-utf8   ${path.relative(ROOT, full)}`);
      continue;
    }
    if (text.includes('\uFFFD')) {
      const line = text.slice(0, text.indexOf('\uFFFD')).split('\n').length;
      findings.push(`replacement-char ${path.relative(ROOT, full)}:${line}`);
    }
    scanned++;
  }
}

walk(ROOT);

if (findings.length) {
  console.log(`FAIL encoding guard (scanned ${scanned} files)`);
  for (const finding of findings) console.log('  ' + finding);
  process.exit(1);
}
console.log(`PASS encoding guard - ${scanned} files, all valid UTF-8, no replacement chars`);
