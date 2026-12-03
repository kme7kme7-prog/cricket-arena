// 首页加载遮罩 + 进度条。在 <head> 里同步运行，比样式表和页面脚本都早。
//
// 进度只来自真实发生的加载，分四段，每段占 25%：
//   样式  <link rel="stylesheet"> 的 load 事件
//   脚本  home.js 开始执行（ArenaEntry.step('js')）
//   封面  home.js 渲染出来的首屏 <img> 的 load + decode
//   字体  首屏用到、浏览器实际发起下载的字体子集（document.fonts 里 status=loading 的）
// 某段里没有东西要等就直接算完成。资源都在缓存里时，整件事在 0.2 秒内结束，
// 进度条还没淡入就揭开了，所以不会每次都看见它；也不为了让人看见而故意拖时间。
//
// 揭开的协议沿用原版 entry-boot.js：window.ArenaEntry.phase 依次为
// loading → settling → revealing → done（或 failed），揭开结束发 portal-entry-done，
// home.js 的入场动画跟随遮罩的实际位置启动。
(() => {
  const html = document.documentElement;
  const ink = html.dataset.theme === 'ink';
  const c = ink
    ? {bg: '#191918', fg: '#ecebe6', faint: '#b6b1a5', track: '#ecebe61f', fill: '#f2a365', tip: '#ecebe6', mark: '#0d0d0c', markFg: '#f2a365', rule: '#ecebe633', shadow: '#3c3a35'}
    : {bg: '#dfe3dd', fg: '#1c2423', faint: '#59635d', track: '#1c24231f', fill: '#1c2423', tip: '#d9fb51', mark: '#1c2423', markFg: '#d9fb51', rule: '#1c242333', shadow: '#a2ad87'};
  const mono = "'Bahnschrift','Consolas',monospace";
  const sans = "'MiSans','HarmonyOS Sans SC','PingFang SC','Microsoft YaHei',system-ui,sans-serif";
  const style = document.createElement('style');
  style.textContent = `
    html[data-entry] { overflow: hidden; }
    #site-entry-cover { position: fixed; inset: 0; z-index: 2147483647; display: grid; place-items: center; background: ${c.bg}; color: ${c.fg}; font: 16px/1.6 ${sans}; }
    #site-entry-cover .entry-load { width: min(560px, calc(100vw - 64px)); opacity: 0; animation: entry-in .3s cubic-bezier(.22,1,.36,1) .18s forwards; }
    @keyframes entry-in { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: none; } }
    #site-entry-cover .entry-brand { display: flex; align-items: center; gap: 16px; font: 400 22px ${sans}; letter-spacing: -.02em; }
    #site-entry-cover .entry-brand b { font-weight: 800; }
    #site-entry-cover .entry-brand small { margin-left: auto; font: 13px ${mono}; letter-spacing: .12em; color: ${c.faint}; }
    #site-entry-cover .entry-mark { display: block; width: 38px; height: 38px; background: ${c.mark}; color: ${c.markFg}; font: 800 34px/.92 ${mono}; text-align: center; transform: skew(-12deg); box-shadow: 3px 3px 0 ${c.shadow}; }
    #site-entry-cover .entry-track { position: relative; height: 5px; margin: 30px 0 12px; background: ${c.track}; overflow: hidden; }
    #site-entry-cover .entry-fill { position: absolute; inset: 0; transform-origin: left; transform: scaleX(0); background: ${c.fill}; }
    #site-entry-cover .entry-meta { display: flex; justify-content: space-between; gap: 16px; font: 13px ${mono}; letter-spacing: .08em; color: ${c.faint}; }
    #site-entry-cover .entry-meta b { color: ${c.fg}; font-weight: 600; font-variant-numeric: tabular-nums; }
    #site-entry-cover .entry-steps { display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin: 26px 0 0; padding: 0; list-style: none; font: 12px ${mono}; letter-spacing: .06em; color: ${c.faint}; }
    #site-entry-cover .entry-steps li { border-top: 2px solid ${c.rule}; padding-top: 8px; transition: color .2s, border-color .2s; }
    #site-entry-cover .entry-steps li span { display: block; font-variant-numeric: tabular-nums; }
    #site-entry-cover .entry-steps li[data-state='active'] { color: ${c.fg}; border-top-color: ${c.fg}; }
    #site-entry-cover .entry-steps li[data-state='done'] { color: ${c.fg}; border-top-color: ${c.fill}; }
    #site-entry-cover .entry-message { display: none; max-width: 420px; padding: 32px; }
    #site-entry-cover[data-failed] .entry-load { display: none; }
    #site-entry-cover[data-failed] .entry-message { display: block; }
    #site-entry-cover .entry-message h1 { font-size: 28px; margin: 0 0 12px; }
    #site-entry-cover .entry-message p { margin: 0 0 24px; color: ${c.faint}; }
    #site-entry-cover .entry-message nav { display: flex; flex-wrap: wrap; gap: 12px; }
    #site-entry-cover .entry-message :is(button, a) { font: inherit; color: inherit; background: transparent; border: 1px solid currentColor; padding: 9px 18px; text-decoration: none; cursor: pointer; }
    @media (prefers-reduced-motion: reduce) { #site-entry-cover .entry-load { animation: none; opacity: 1; } }
  `;
  document.head.append(style);
  html.dataset.entry = 'loading';

  const ORDER = ['css', 'js', 'img', 'font'];
  const LABEL = {css: '样式', js: '脚本', img: '封面', font: '字体'};
  const steps = Object.fromEntries(ORDER.map((k) => [k, {done: 0, total: 0, closed: false}]));
  let phase = 'loading';
  let cover, fill, pct, now, items;
  let shown = 0; // 画在条上的值，只增不减，向 target 缓动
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
      li.lastChild.textContent = s.total ? `${s.done}/${s.total}` : stepDone(k) ? '—' : '…';
    }
    if (shown < t || phase === 'loading' || phase === 'settling') kick();
  }
  // 下一帧重画；后台或不渲染时 requestAnimationFrame 不来，用 50ms 定时器兜底。
  let timer = 0;
  function tick() {
    cancelAnimationFrame(raf);
    clearTimeout(timer);
    raf = timer = 0;
    paint();
  }
  const kick = () => { if (!raf && !timer) { raf = requestAnimationFrame(tick); timer = setTimeout(tick, 50); } };

  // 把一个等待挂到某一段上。失败也算「这一项结束了」：一张封面挂了不该卡死首页。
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
        '<div class="entry-brand"><span class="entry-mark" aria-hidden="true">≡</span><span>ARENA OF <b>BIAS</b></span><small>蛐蛐场</small></div>' +
        '<div class="entry-track" role="progressbar" aria-label="首页加载进度" aria-valuemin="0" aria-valuemax="100"><div class="entry-fill"></div></div>' +
        '<div class="entry-meta"><span class="entry-now">正在载入</span><b class="entry-pct">0%</b></div>' +
        '<ol class="entry-steps">' + ORDER.map((k) => `<li data-step="${k}">${LABEL[k]}<span>…</span></li>`).join('') + '</ol>' +
      '</section>' +
      '<section class="entry-message" role="alert"><h1>加载失败</h1><p>首页没能加载完成。可以重试，或者直接去旧版首页。</p>' +
        '<nav><button type="button">重新加载</button><a href="/portal.html">旧版首页</a></nav></section>';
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

  // <body> 一出现就挂遮罩，这时样式表多半还在下载，进度能从 0 开始走。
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
    // 样式表都写在 <head> 里，body 出现时已经全部登记完。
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
  // 25 秒还没好就报失败；但页面不可见时不算（后台标签页本来就会被节流）。
  let deadline = 0;
  const arm = () => { clearTimeout(deadline); deadline = setTimeout(() => (document.hidden ? arm() : fail()), 25000); };
  arm();
  addEventListener('error', (event) => {
    const t = event.target;
    if (t instanceof HTMLScriptElement || (t instanceof HTMLLinkElement && t.rel === 'stylesheet')) fail();
  }, true);

  // 后台标签页里 requestAnimationFrame 不触发；最多等 50ms，免得在后台打开的首页卡到超时。
  const frame = () => new Promise((resolve) => { requestAnimationFrame(resolve); setTimeout(resolve, 50); });
  function imageReady(img) {
    img.loading = 'eager';
    // decode() 让图片在揭开时已经解好码；但不渲染的页面里它可能迟迟不返回，最多等 300ms。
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

  // home.js 渲染完首屏后调用。
  async function ready(root) {
    if (phase !== 'loading') return;
    phase = 'settling';
    try {
      mount();
      close('js');
      await frame();
      const imgs = [...root.querySelectorAll('img')].filter(onScreen);
      const waits = imgs.map((img) => track('img', imageReady(img)));
      close('img');
      // 首屏排版完成后，浏览器只会为实际出现的字符发起字体子集下载。
      // 本机跑批压测可能短暂阻塞静态文件，字体最多等 1.2 秒，超时直接揭幕让字库后台 swap，绝不卡死首页。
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
      // 进度条已经露出来了，就让它走满再揭开；没露出来（缓存命中）就直接揭开。
      const visible = cover && performance.now() - mountedAt > 180;
      const fillBy = performance.now() + 500;
      while (visible && shown < .999 && !document.hidden && performance.now() < fillBy) { kick(); await frame(); }
      await frame();
      if (phase !== 'settling') return;
      phase = 'revealing';
      clearTimeout(deadline);
      delete html.dataset.entry;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      // 页面可以自己接管揭开（window.ArenaEntry.reveal = async (cover) => {...}），
      // 例如 /one/ 把进度条变成地平线。最多等 4 秒，超时照常移除遮罩。
      const custom = window.ArenaEntry.reveal;
      if (typeof custom === 'function' && cover) {
        await Promise.race([Promise.resolve().then(() => custom(cover, {reduced})).catch(() => {}), new Promise((r) => setTimeout(r, 4000))]);
      } else if (!reduced && cover) {
        // 不渲染的页面里动画时间轴可能不走，同样加一个上限。
        const wipe = cover.animate([{transform: 'translateX(0)'}, {transform: 'translateX(100%)'}],
          {duration: 650, easing: 'cubic-bezier(.65,0,.25,1)', fill: 'forwards'});
        await Promise.race([wipe.finished, new Promise((r) => setTimeout(r, 800))]);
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
