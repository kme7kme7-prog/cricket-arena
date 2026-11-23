// 天梯页的浏览器验收脚本（仅本地使用，不进产品路径）。
// 打开两个 tab、点开一份回放、截一张窄屏图，并把 console 错误全部打出来。
const puppeteer = require('puppeteer');
const path = require('node:path');

const BASE = process.env.BASE || 'http://127.0.0.1:8199/ladder/';
const OUT = path.join(__dirname, 'shots');

(async () => {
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

  await page.setViewport({width: 1440, height: 1100});
  await page.goto(BASE, {waitUntil: 'networkidle0'});
  await new Promise((r) => setTimeout(r, 1200));
  await page.screenshot({path: path.join(OUT, 'ladder-hall.png')});

  const report = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#rankings tr')].map((tr) =>
      [...tr.children].map((td) => td.textContent.trim().replace(/\s+/g, ' '))
    );
    return {
      rows,
      entryCount: document.getElementById('entry-count')?.textContent,
      matchCount: document.getElementById('match-count')?.textContent,
      seedCount: document.getElementById('seed-count')?.textContent,
      queueLabel: document.getElementById('queue-label')?.textContent,
      hasQueueButtons: Boolean(
        document.getElementById('queue-pause') || document.getElementById('queue-resume') || document.getElementById('queue-cancel')
      ),
      tabs: [...document.querySelectorAll('[data-tab]')].map((b) => b.dataset.tab),
      bodyScrollWidth: document.body.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });

  // 对战记录
  await page.click('[data-tab="matches"]');
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({path: path.join(OUT, 'ladder-matches.png')});
  const matchCards = await page.evaluate(() => ({
    count: document.querySelectorAll('.match-card').length,
    text: [...document.querySelectorAll('.match-card')].map((b) =>
      b.textContent.trim().replace(/\s+/g, ' ')
    ),
  }));

  // 回放弹窗
  await page.click('.match-card');
  await new Promise((r) => setTimeout(r, 1500));
  await page.screenshot({path: path.join(OUT, 'ladder-replay.png')});
  const replay = await page.evaluate(() => ({
    open: document.getElementById('replay-dialog')?.open,
    title: document.getElementById('replay-title')?.textContent,
    meta: document.getElementById('replay-meta')?.textContent,
    clock: document.getElementById('clock')?.textContent,
    players: document.getElementById('replay-players')?.textContent.trim().replace(/\s+/g, ' '),
    seekMax: document.getElementById('seek')?.max,
  }));
  await page.evaluate(() => document.getElementById('replay-dialog').close());

  // 详情弹窗
  await page.click('[data-tab="hall"]');
  await new Promise((r) => setTimeout(r, 300));
  await page.click('.entry-button');
  await new Promise((r) => setTimeout(r, 400));
  await page.screenshot({path: path.join(OUT, 'ladder-detail.png')});
  const detail = await page.evaluate(() => ({
    open: document.getElementById('detail-dialog')?.open,
    title: document.getElementById('detail-title')?.textContent,
    body: document.getElementById('detail-body')?.textContent.trim().replace(/\s+/g, ' '),
  }));
  await page.evaluate(() => document.getElementById('detail-dialog').close());

  // 参赛指南 + 墨色主题
  await page.click('[data-tab="guide"]');
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({path: path.join(OUT, 'ladder-guide.png')});
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'ink';
  });
  await page.click('[data-tab="hall"]');
  await new Promise((r) => setTimeout(r, 500));
  await page.screenshot({path: path.join(OUT, 'ladder-ink.png')});
  await page.evaluate(() => {
    document.documentElement.dataset.theme = 'paper';
  });

  // 窄屏
  await page.setViewport({width: 390, height: 1000});
  await new Promise((r) => setTimeout(r, 900));
  await page.screenshot({path: path.join(OUT, 'ladder-mobile.png')});
  const mobile = await page.evaluate(() => ({
    scrollWidth: document.body.scrollWidth,
    innerWidth: window.innerWidth,
  }));

  // 不支持的端点表述
  const unsupported = await page.evaluate(async () => {
    const out = {};
    for (const url of ['/api/queue', '/api/versions', '/api/batches', '/api/activate']) {
      const r = await fetch(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"action":"pause"}'});
      out[url] = {status: r.status, body: await r.json()};
    }
    return out;
  });

  console.log(JSON.stringify({report, matchCards, replay, detail, mobile, unsupported, errors}, null, 2));
  await browser.close();
})();
