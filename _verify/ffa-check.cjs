// 四人混战页的浏览器验收脚本（仅本地使用，不进产品路径）。
// 打开 /ffa/，确认四席名单、榜单表格、回放的棋盘与回合计数是真的，
// 并截纸面 / 墨色 / 窄屏三张图。任何一个数字是空的就判失败。
const puppeteer = require('puppeteer');
const path = require('node:path');
const {spawn} = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PORT || 8127);
const BASE = process.env.BASE || 'http://127.0.0.1:' + PORT + '/ffa/';
const OUT = path.join(__dirname, 'shots');

// 自己起一个服务，免得「忘了先开 arena」变成一次假失败。
const startServer = async () => {
  const server = spawn(process.execPath, [path.join(ROOT, 'tools', 'arena.cjs')], {
    cwd: ROOT,
    env: {...process.env, PORT: String(PORT), HOST: '127.0.0.1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 40; i++) {
    try {
      await fetch('http://127.0.0.1:' + PORT + '/api/ffa');
      return server;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error('arena 没有在 ' + (PORT * 1) + ' 端口起来');
};

(async () => {
  const server = await startServer();
  const browser = await puppeteer.launch({
    headless: 'new',
    executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    args: ['--no-sandbox', '--disable-gpu'],
  });
  const page = await browser.newPage();
  const errors = [];
  page.on('console', (m) => {
    if (m.type() === 'error' || m.type() === 'warning') errors.push(m.type() + ': ' + m.text());
  });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url() + ' ' + r.failure()?.errorText));

  await page.setViewport({width: 1440, height: 1200});
  await page.goto(BASE, {waitUntil: 'networkidle0'});
  await new Promise((r) => setTimeout(r, 1500));

  const probe = () => {
    const txt = (id) => {
      const n = document.getElementById(id);
      return n ? n.textContent.trim().replace(/\s+/g, ' ') : null;
    };
    const rows = [...document.querySelectorAll('#standings tbody tr')].map((tr) =>
      [...tr.children].map((td) => td.textContent.trim().replace(/\s+/g, ' '))
    );
    const canvas = document.getElementById('board');
    // 画的棋盘不是空白：抓像素看有多少非背景色。
    let painted = 0;
    if (canvas && canvas.width) {
      const ctx = canvas.getContext('2d');
      const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
      const seen = new Set();
      for (let i = 0; i < data.length; i += 4 * 37) seen.add([data[i], data[i + 1], data[i + 2]].join(','));
      painted = seen.size;
    }
    return {
      seats: [0, 1, 2, 3].map((i) => ({name: txt('seat' + i), land: txt('land' + i), army: txt('army' + i)})),
      standingsRows: rows,
      emptyNote: txt('standings'),
      counter: txt('counter'),
      rulesBadge: txt('rules-badge'),
      boardSize: txt('board-size'),
      footState: txt('foot-state'),
      canvasPaintedColors: painted,
      canvasW: canvas ? canvas.width : 0,
    };
  };

  const paper = await page.evaluate(probe);
  await page.screenshot({path: path.join(OUT, 'ffa-paper.png'), fullPage: true});

  // 抽一帧看棋盘真的变了：拖进度条。
  await page.evaluate(() => {
    const seek = document.getElementById('seek');
    if (seek && Number(seek.max) > 0) {
      seek.value = String(Math.floor(Number(seek.max) * 0.6));
      seek.dispatchEvent(new Event('input', {bubbles: true}));
    }
  });
  await new Promise((r) => setTimeout(r, 400));
  const mid = await page.evaluate(probe);
  await page.screenshot({path: path.join(OUT, 'ffa-midframe.png'), fullPage: true});

  // 切到某一席视野，确认画布重画。
  await page.evaluate(() => {
    const view = document.getElementById('view');
    view.value = '1';
    view.dispatchEvent(new Event('change', {bubbles: true}));
  });
  await new Promise((r) => setTimeout(r, 400));
  const seatView = await page.evaluate(probe);
  await page.screenshot({path: path.join(OUT, 'ffa-seatview.png'), fullPage: true});

  // 墨色主题
  await page.evaluate(() => document.getElementById('theme').click());
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({path: path.join(OUT, 'ffa-ink.png'), fullPage: true});

  // 窄屏（手机）
  await page.evaluate(() => document.getElementById('theme').click());
  await page.setViewport({width: 390, height: 900});
  await new Promise((r) => setTimeout(r, 700));
  await page.screenshot({path: path.join(OUT, 'ffa-mobile.png'), fullPage: true});

  await browser.close();
  server.kill();

  const fail = [];
  if (paper.standingsRows.some((r) => r.length !== 6)) fail.push('榜单列数不是 6：' + JSON.stringify(paper.standingsRows[0]));
  if (!paper.seats.some((s) => s.name && s.name !== '—')) fail.push('四席名单没有名字');
  if (!paper.counter || !/回合/.test(paper.counter)) fail.push('回合计数没有出现：' + paper.counter);
  if (!paper.boardSize || !/\d+\s*[×x]\s*\d+/.test(paper.boardSize)) fail.push('棋盘尺寸没有出现：' + paper.boardSize);
  if (paper.canvasPaintedColors < 4) fail.push('画布几乎没有画东西：' + paper.canvasPaintedColors + ' 色');
  if (mid.counter === paper.counter) fail.push('拖进度条后回合计数没变');
  if (seatView.counter === null) fail.push('切换视野后页面报错');
  if (errors.length) fail.push('console 有 ' + errors.length + ' 条错误');

  console.log(JSON.stringify({
    verdict: fail.length ? 'FAIL' : 'PASS',
    failures: fail,
    paper: {counter: paper.counter, boardSize: paper.boardSize, rules: paper.rulesBadge, foot: paper.footState, colorCount: paper.canvasPaintedColors},
    seats: paper.seats,
    standings: paper.standingsRows,
    midCounter: mid.counter,
    seatViewCounter: seatView.counter,
    errors,
    shots: ['ffa-paper.png', 'ffa-midframe.png', 'ffa-seatview.png', 'ffa-ink.png', 'ffa-mobile.png'],
  }, null, 2));
  process.exitCode = fail.length ? 1 : 0;
})().catch((e) => {
  console.error('PROBE FAILED: ' + e.message);
  process.exitCode = 1;
});
