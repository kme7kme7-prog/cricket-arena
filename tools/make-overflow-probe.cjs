'use strict';
// Write a probe page that loads the real viewer in a 390px-wide iframe and
// reports which elements overflow the viewport. Measuring beats guessing.
const fs = require('fs');
const path = require('path');

const page = `<!doctype html><html><head><meta charset="utf-8">
<style>body{margin:0;font:12px monospace}#out{white-space:pre-wrap;padding:8px}</style>
</head><body>
<iframe id="f" src="/" style="width:390px;height:844px;border:0"></iframe>
<pre id="out">measuring…</pre>
<script>
const f = document.getElementById('f');
f.onload = () => setTimeout(() => {
  const d = f.contentDocument, w = f.contentWindow;
  const vw = d.documentElement.clientWidth;
  const lines = [];
  lines.push('viewport clientWidth = ' + vw);
  lines.push('document scrollWidth = ' + d.documentElement.scrollWidth);
  lines.push('body scrollWidth     = ' + d.body.scrollWidth);
  lines.push('overflow             = ' + (d.documentElement.scrollWidth - vw) + 'px');
  lines.push('');
  lines.push('elements whose right edge exceeds ' + vw + 'px:');
  const all = d.querySelectorAll('*');
  let n = 0;
  for (const el of all) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) continue;
    if (r.right > vw + 1) {
      n++;
      if (n <= 22) {
        const id = el.id ? '#' + el.id : '';
        const cls = el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).join('.') : '';
        lines.push('  ' + el.tagName.toLowerCase() + id + cls + '  left=' + Math.round(r.left) + ' right=' + Math.round(r.right) + ' w=' + Math.round(r.width));
      }
    }
  }
  lines.push('total overflowing elements: ' + n);
  document.getElementById('out').textContent = lines.join('\\n');
  document.title = 'READY';
}, 1500);
</script></body></html>`;

fs.writeFileSync(path.join(__dirname, '..', 'web', '_overflow.html'), page, 'utf8');
console.log('wrote web/_overflow.html');
