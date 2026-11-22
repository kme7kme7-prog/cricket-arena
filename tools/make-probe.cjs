'use strict';
// Sample the computed colours of the real cascade (classic/web/style.css then
// style.css) so the restored page can be checked against the documented
// palette instead of eyeballed. Writes results to stdout as plain text.
const fs = require('fs');
const path = require('path');

const web = path.join(__dirname, '..', 'web');

const page = `<!doctype html><html data-theme="paper"><head><meta charset="utf-8">
<link rel="stylesheet" href="/classic/web/style.css">
<link rel="stylesheet" href="/style.css">
</head><body>
<div class="desk"><header><a class="brand"><span class="brand-mark"><i></i><i></i><i></i></span>蛐蛐场</a>
<nav class="header-actions"><a class="text-button">战绩榜</a></nav></header>
<main><aside class="briefing"><h1>寸土必争<span>将军对垒。</span></h1>
<nav class="mode-tabs"><button aria-pressed="true">正式对局</button></nav>
<div class="legend"><span><i class="legend-mark mountain"></i>山地</span></div></aside>
<section class="arena"><div class="arena-heading"><span class="badge">正式对局</span></div>
<div class="board-wrap"><canvas width="40" height="40"></canvas></div></section>
<aside class="roster-side"><article class="entrant"><b>蓝方</b></article>
<div class="tile-readout"><p>地块详情</p></div></aside></main>
<footer><div><i class="status-dot"></i>状态</div></footer></div>
<pre id="out">pending</pre>
<script>
const pick = (sel) => document.querySelector(sel);
const rows = [];
const probes = [
  ['body','background-color,color'],
  ['.desk','background-color'],
  ['h1','font-family,font-size,color'],
  ['h1 span','color'],
  ['.brand-mark i','background-color,border-radius'],
  ['.mode-tabs button[aria-pressed=true]','border-bottom-color,color'],
  ['.badge','color,border-top-color'],
  ['canvas','background-color,border-top-width,border-top-color'],
  ['.entrant','border-left-color,border-left-width'],
  ['.tile-readout','border-top-color'],
  ['footer','border-top-color'],
  ['.text-button','color'],
];
for (const [sel, props] of probes) {
  const el = pick(sel);
  if (!el) { rows.push(sel + ' :: MISSING'); continue; }
  const s = getComputedStyle(el);
  const vals = props.split(',').map(p => p + '=' + s.getPropertyValue(p).trim());
  rows.push(sel + ' :: ' + vals.join('  '));
}
// root custom properties, the actual palette contract
const cs = getComputedStyle(document.documentElement);
for (const v of ['--paper','--panel','--ink','--muted','--line','--soft','--accent','--green']) {
  rows.push('root ' + v + ' = ' + cs.getPropertyValue(v).trim());
}
document.getElementById('out').textContent = rows.join('\\n');
</script></body></html>`;

fs.writeFileSync(path.join(web, '_probe.html'), page, 'utf8');
console.log('wrote web/_probe.html');
