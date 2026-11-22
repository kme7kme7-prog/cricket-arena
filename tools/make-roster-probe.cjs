'use strict';
// Verify the classic roster end-to-end in a real browser context: fetch
// roster.json, fetch each bot, re-hash with WebCrypto, and compare, which is
// exactly what web/classic/web/app.js does before accepting a bot.
const fs = require('fs');
const path = require('path');

const page = `<!doctype html><html><head><meta charset="utf-8"></head><body>
<pre id="out">RUNNING</pre>
<script>
(async () => {
  const lines = [];
  try {
    const r = await fetch('/generals/roster.json');
    lines.push('roster status   : ' + r.status);
    const roster = await r.json();
    lines.push('roster entries  : ' + roster.length);
    lines.push('is array        : ' + Array.isArray(roster));
    let ok = 0, bad = 0, idbad = 0;
    for (const e of roster) {
      if (!/^[a-z][a-z0-9-]{1,39}$/.test(e.id)) { idbad++; lines.push('  BAD ID ' + e.id); }
      const br = await fetch('/generals/bots/' + e.id + '.js');
      if (!br.ok) { bad++; lines.push('  FETCH FAIL ' + e.id + ' ' + br.status); continue; }
      const buf = await br.arrayBuffer();
      const d = await crypto.subtle.digest('SHA-256', buf);
      const hex = [...new Uint8Array(d)].map(n => n.toString(16).padStart(2, '0')).join('');
      if (hex === e.sha256) ok++; else { bad++; lines.push('  SHA MISMATCH ' + e.id); }
    }
    lines.push('hash verified   : ' + ok + ' ok / ' + bad + ' bad / ' + idbad + ' bad ids');
  } catch (err) {
    lines.push('ERROR: ' + err.message);
  }
  document.getElementById('out').textContent = lines.join('\\n');
})();
</script></body></html>`;

fs.writeFileSync(path.join(__dirname, '..', 'web', '_lib.html'), page, 'utf8');
console.log('wrote web/_lib.html');
