const fs=require('fs');
const html=`<!doctype html><meta charset=utf-8><body><output id=o>x</output>
<script>document.getElementById('o').textContent='hash=['+location.hash+']';</script>`;
fs.writeFileSync('_verify/tmp/hash.html', html);
const {execFileSync}=require('node:child_process');
const out=execFileSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
 ['--headless=new','--disable-gpu','--no-sandbox','--virtual-time-budget=3000','--dump-dom',
  'file:///C:/proj/cricket-arena/_verify/tmp/hash.html#replay'],{encoding:'utf8',timeout:60000});
console.log(out.match(/<output[^>]*>[^<]*<\/output>/)?.[0]);
