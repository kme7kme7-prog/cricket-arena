// Hero 首页加载遮罩 + 进度条（暖纸 / 墨色 / 焦橙红档案体系）。
// 仅在根路径 Hero 首页（/）引入；进入 /machine/ 擂台机菜单不再重复弹窗加载。
// 从站内返回 Hero（aob-dossier-transit: hero-back）时直接跳过遮罩，秒切归位。
(() => {
  const html = document.documentElement;
  if (html.dataset.transit === '1') {
    window.ArenaEntry = {
      ready() { dispatchEvent(new Event('portal-entry-done')); },
      fail() {},
      step() {},
      get phase() { return 'done'; },
    };
    return;
  }

  const ink = html.dataset.theme === 'ink';
  const c = ink
    ? {
        bg: '#1a1917',
        sheet: '#23221f',
        fg: '#ebe6db',
        faint: '#a29b8e',
        track: 'rgb(235 230 219 / 12%)',
        fill: '#e86a40',
        mark: '#ebe6db',
        markFg: '#1a1917',
        rule: 'rgb(235 230 219 / 22%)',
        shadow: '#2c2b27',
      }
    : {
        bg: '#e8e4da',
        sheet: '#f5f2eb',
        fg: '#1f1e1b',
        faint: '#6d675c',
        track: 'rgb(31 30 27 / 12%)',
        fill: '#c8471f',
        mark: '#1f1e1b',
        markFg: '#f5f2eb',
        rule: 'rgb(31 30 27 / 24%)',
        shadow: '#d2cbbd',
      };
  const mono = "ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, monospace";
  const sans = "'MiSans', 'HarmonyOS Sans SC', 'PingFang SC', 'Microsoft YaHei', system-ui, sans-serif";
  const style = document.createElement('style');
  style.textContent = `
    html[data-entry] { overflow: hidden; }
    #site-entry-cover { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: ${c.bg}; color: ${c.fg}; font: 15px/1.6 ${sans}; }
    #site-entry-cover .entry-load { width: min(520px, calc(100vw - 56px)); opacity: 0; animation: entry-in .28s cubic-bezier(.22,1,.36,1) .12s forwards; }
    @keyframes entry-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    #site-entry-cover .entry-brand { display: flex; align-items: center; gap: 14px; font: 400 20px ${sans}; letter-spacing: -.01em; }
    #site-entry-cover .entry-brand b { font-weight: 700; letter-spacing: .02em; }
    #site-entry-cover .entry-brand em { font: 500 11px ${mono}; font-style: normal; letter-spacing: .16em; color: ${c.faint}; margin-left: 2px; }
    #site-entry-cover .entry-brand small { margin-left: auto; font: 600 11px ${mono}; letter-spacing: .14em; color: ${c.fill}; }
    #site-entry-cover .entry-mark { position: relative; display: grid; place-items: center; width: 34px; height: 34px; background: ${c.mark}; color: ${c.markFg}; font: 800 24px/1 ${mono}; transform: skew(-10deg); box-shadow: 3px 3px 0 ${c.shadow}; }
    #site-entry-cover .entry-mark::after { content: ''; position: absolute; left: 0; right: 0; top: 0; height: 2.5px; background: ${c.fill}; }
    #site-entry-cover .entry-track { position: relative; height: 3px; margin: 28px 0 12px; background: ${c.track}; overflow: hidden; }
    #site-entry-cover .entry-fill { position: absolute; inset: 0; transform-origin: left; transform: scaleX(0); background: ${c.fill}; }
    #site-entry-cover .entry-meta { display: flex; justify-content: space-between; gap: 16px; font: 12px ${mono}; letter-spacing: .08em; color: ${c.faint}; }
    #site-entry-cover .entry-meta b { color: ${c.fg}; font-weight: 600; font-variant-numeric: tabular-nums; }
    #site-entry-cover .entry-steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 24px 0 0; padding: 0; list-style: none; font: 11.5px ${mono}; letter-spacing: .06em; color: ${c.faint}; }
    #site-entry-cover .entry-steps li { border-top: 1.5px solid ${c.rule}; padding-top: 8px; transition: color .2s, border-color .2s; }
    #site-entry-cover .entry-steps li span { display: block; margin-top: 2px; font-variant-numeric: tabular-nums; }
    #site-entry-cover .entry-steps li[data-state='active'] { color: ${c.fg}; border-top-color: ${c.fg}; }
    #site-entry-cover .entry-steps li[data-state='done'] { color: ${c.fg}; border-top-color: ${c.fill}; }
    #site-entry-cover .entry-message { display: none; max-width: 420px; padding: 28px; background: ${c.sheet}; border: 1px solid ${c.rule}; }
    #site-entry-cover[data-failed] .entry-load { display: none; }
    #site-entry-cover[data-failed] .entry-message { display: block; }
    #site-entry-cover .entry-message h1 { font-size: 24px; margin: 0 0 10px; }
    #site-entry-cover .entry-message p { margin: 0 0 22px; color: ${c.faint}; font-size: 14px; }
    #site-entry-cover .entry-message nav { display: flex; flex-wrap: wrap; gap: 10px; }
    #site-entry-cover .entry-message :is(button, a) { font: 500 14px ${sans}; color: inherit; background: transparent; border: 1px solid ${c.rule}; padding: 8px 16px; text-decoration: none; cursor: pointer; }
    @media (prefers-reduced-motion: reduce) { #site-entry-cover .entry-load { animation: none; opacity: 1; } }
  `;
  document.head.append(style);
  html.dataset.entry = 'loading';

  const ORDER = ['css', 'js', 'img', 'font'];
  const LABEL = {css: '样式', js: '脚本', img: '档案', font: '字体'};
  const steps = Object.fromEntries(ORDER.map((k) => [k, {done: 0, total: 0, closed: false}]));
  let phase = 'loading';
  let cover, fill, pct, now, items;
  let shown = 0;
  let raf = 0;

  const target = () => ORDER.reduce((sum, k) => {
    const s = steps[k];
    const part = s.closed && s.done >= s.total ? 1 : s.total ? s.done / s.total * (s.closed ? 1 : .9) : 0;
    return sum + part / ORDER.length;
  }, 0);
  const stepDone = (k) => steps[k].closed && steps[k].done >= steps[k].total;

  function paint() {
    if (!cover) return;
    const t = target();
    shown = Math.max(shown, shown + (t - shown) * .22);
    if (t - shown < .002) shown = t;
    fill.style.transform = `scaleX(${shown})`;
    pct.textContent = `${Math.round(shown * 100)}%`;
    const active = ORDER.find((k) => !stepDone(k));
    now.textContent = active ? `正在载入${LABEL[active]}` : '准备就绪';
    for (const k of ORDER) {
      const s = steps[k];
      const li = items[k];
      li.dataset.state = stepDone(k) ? 'done' : k === active ? 'active' : '';
      li.lastChild.textContent = s.total ? `${s.done}/${s.total}` : stepDone(k) ? 'OK' : '…';
    }
    if (shown < t || phase === 'loading' || phase === 'settling') kick();
  }
  let timer = 0;
  function tick() {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
    paint();
  }
  const kick = () => { if (!raf && !timer) { raf = requestAnimationFrame(tick); timer = setTimeout(tick, 50); } };

  function track(k, promise) {
    steps[k].total++;
    kick();
    return Promise.resolve(promise).catch(() => {}).then(() => { steps[k].done++; kick(); });
  }
  function close(k) { steps[k].closed = true; kick(); }

  function mount() {
    if (cover || !document.body) return;
    cover = document.createElement('div');
    cover.id = 'site-entry-cover';
    cover.innerHTML =
      '<section class="entry-load" aria-live="polite">' +
        '<div class="entry-brand"><span class="entry-mark" aria-hidden="true">≡</span><span><b>蛐蛐场</b> <em>ARENA OF BIAS</em></span><small>00 / BOOT</small></div>' +
        '<div class="entry-track" role="progressbar" aria-label="首页加载进度" aria-valuemin="0" aria-valuemax="100"><div class="entry-fill"></div></div>' +
        '<div class="entry-meta"><span class="entry-now">正在载入</span><b class="entry-pct">0%</b></div>' +
        '<ol class="entry-steps">' + ORDER.map((k) => `<li data-step="${k}">${LABEL[k]}<span>…</span></li>`).join('') + '</ol>' +
      '</section>' +
      '<section class="entry-message" role="alert"><h1>加载超时</h1><p>首页没能完成初始化，可以直接进入擂台机菜单或重试。</p>' +
        '<nav><button type="button">重新加载</button><a href="/machine/">进入擂台机</a><a href="/portal.html">旧版首页</a></nav></section>';
    document.body.prepend(cover);
    fill = cover.querySelector('.entry-fill');
    pct = cover.querySelector('.entry-pct');
    now = cover.querySelector('.entry-now');
    items = Object.fromEntries(ORDER.map((k) => [k, cover.querySelector(`[data-step="${k}"]`)]));
    cover.querySelector('button').onclick = () => location.reload();
    const bar = cover.querySelector('[role=progressbar]');
    new MutationObserver(() => bar.setAttribute('aria-valuenow', parseInt(pct.textContent, 10) || 0))
      .observe(pct, {childList: true});
    watchStylesheets();
    if (phase === 'failed') cover.setAttribute('data-failed', '');
    kick();
  }

  if (document.body) mount();
  else {
    const mo = new MutationObserver(() => { if (document.body) { mo.disconnect(); mount(); } });
    mo.observe(html, {childList: true});
    document.addEventListener('DOMContentLoaded', mount, {once: true});
  }

  function watchStylesheets() {
    for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
      if (link.sheet) { track('css', null); continue; }
      track('css', new Promise((resolve, reject) => {
        link.addEventListener('load', resolve, {once: true});
        link.addEventListener('error', () => { fail(); reject(); }, {once: true});
      }));
    }
    close('css');
  }

  function fail() {
    if (phase === 'done' || phase === 'revealing' || phase === 'failed') return;
    phase = 'failed';
    clearTimeout(deadline);
    if (cover) {
      cover.setAttribute('data-failed', '');
      cover.querySelector('button').focus({preventScroll: true});
    }
  }
  let deadline = 0;
  const arm = () => { clearTimeout(deadline); deadline = setTimeout(() => (document.hidden ? arm() : fail()), 25000); };
  arm();
  addEventListener('error', (event) => {
    const t = event.target;
    if (t instanceof HTMLScriptElement || (t instanceof HTMLLinkElement && t.rel === 'stylesheet')) fail();
  }, true);

  const frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 50); });
  function imageReady(img) {
    img.loading = 'eager';
    const decoded = () => !img.naturalWidth ? Promise.reject(new Error('image'))
      : Promise.race([img.decode ? img.decode().catch(() => {}) : null, new Promise((r) => setTimeout(r, 300))]);
    if (img.complete) return decoded();
    return new Promise((resolve, reject) => {
      img.addEventListener('load', () => decoded().then(resolve, reject), {once: true});
      img.addEventListener('error', reject, {once: true});
    });
  }
  const onScreen = (el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.height && r.top < innerHeight / .8 && r.bottom > 0;
  };

  async function ready(root, {assetPromise = null} = {}) {
    if (phase !== 'loading') return;
    phase = 'settling';
    try {
      mount();
      close('js');
      await frame();
      const imgs = [...root.querySelectorAll('img')].filter(onScreen);
      const waits = imgs.map((img) => track('img', imageReady(img)));
      if (assetPromise) waits.push(track('img', Promise.race([assetPromise, new Promise((r) => setTimeout(r, 900))])));
      close('img');
      await frame();
      const fontWaits = [];
      for (const face of document.fonts) if (face.status === 'loading') fontWaits.push(track('font', face.loaded));
      close('font');
      await Promise.all([
        ...waits,
        Promise.race([
          Promise.all([...fontWaits, document.fonts.ready]),
          new Promise((r) => setTimeout(() => { steps.font.done = steps.font.total; kick(); r(); }, 1200)),
        ]),
      ]);
      if (phase !== 'settling') return;
      const visible = cover && performance.now() - mountedAt > 140;
      const fillBy = performance.now() + 480;
      while (visible && shown < .999 && !document.hidden && performance.now() < fillBy) { kick(); await frame(); }
      await frame();
      if (phase !== 'settling') return;
      phase = 'revealing';
      clearTimeout(deadline);
      delete html.dataset.entry;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      const custom = window.ArenaEntry.reveal;
      if (typeof custom === 'function' && cover) {
        await Promise.race([Promise.resolve().then(() => custom(cover, {reduced})).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
      } else if (!reduced && cover) {
        const wipe = cover.animate([{transform: 'translateX(0)'}, {transform: 'translateX(100%)'}],
          {duration: 580, easing: 'cubic-bezier(.65,0,.25,1)', fill: 'forwards'});
        await Promise.race([wipe.finished, new Promise((r) => setTimeout(r, 750))]);
      }
      cover && cover.remove();
      style.remove();
      phase = 'done';
      dispatchEvent(new Event('portal-entry-done'));
    } catch { fail(); }
  }
  const mountedAt = performance.now();

  window.ArenaEntry = {
    ready,
    fail,
    step(k) { if (k === 'js') { track('js', null); } },
    get phase() { return phase; },
  };
})();
