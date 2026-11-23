'use strict';
// 生成 games/tanks/roster.json。
//
// 哈希不抄 provenance.json，而是**对复制后的文件实测**：抄登记值会掩盖
// 「复制时拷错了」这一类错误。登记值只在实测不符时作为 registeredSha256
// 一并写下来，让「这份字节和上一代登记的不一样」这件事有据可查，
// 而不是悄悄消失。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const SRC = 'C:/proj/_old-show1/app/tanks';
const DST = __dirname;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const prov = JSON.parse(fs.readFileSync(path.join(SRC, 'provenance.json'), 'utf8'));

const entries = [];
for (const b of prov.bots) {
  const file = path.join(DST, 'bots', b.id + '.js');
  if (!fs.existsSync(file)) throw new Error('缺少 bot 文件：' + file);
  const actual = sha256(fs.readFileSync(file));
  const entry = {
    id: b.id,
    name: b.name,
    model: b.model || '',
    reasoningEffort: b.reasoningEffort || 'default',
    sha256: actual,
  };
  if (b.origin) entry.origin = b.origin;
  if (actual !== b.sha256) {
    entry.registeredSha256 = b.sha256;
    entry.note = '当前字节与上一代 provenance.json 的登记值不符，以实测值为准';
  }
  entries.push(entry);
}

const out = {
  source: 'Tank / rules 2.6.0 · bots/',
  note:
    '22 份四人坦克 bot，逐字节复制自 C:/proj/_old-show1/app/tanks/bots/。' +
    'sha256 是对本仓库文件实测的结果，不是转抄。' +
    'registeredSha256 只在实测与上一代登记不符时出现。',
  entries,
};
fs.writeFileSync(path.join(DST, 'roster.json'), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log('roster entries: ' + entries.length
  + ' · 与登记不符: ' + entries.filter((e) => e.registeredSha256).length);
