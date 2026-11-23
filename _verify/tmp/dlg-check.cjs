// Does showModal() work in headless Edge, and does our open path run?
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const html = `<!doctype html><meta charset=utf-8><body>
<dialog id=d><p>hello</p></dialog>
<output id=o>init</output>
<script>
try { document.getElementById('d').showModal();
  document.getElementById('o').textContent = 'open=' + document.getElementById('d').open;
} catch(e) { document.getElementById('o').textContent = 'ERR ' + e.message; }
</script>`;
fs.writeFileSync('_verify/tmp/dlg.html', html);
const out = execFileSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ['--headless=new','--disable-gpu','--no-sandbox','--virtual-time-budget=3000','--dump-dom',
   'file:///C:/proj/cricket-arena/_verify/tmp/dlg.html'], {encoding:'utf8', timeout:60000});
console.log(out.match(/<output[^>]*>[^<]*<\/output>/)?.[0]);
console.log(out.match(/<dialog[^>]*>/)?.[0]);
