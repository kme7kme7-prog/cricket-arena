// 蛐蛐场 · 「抽出卷宗 · 桌上摊牌」跨页物理过渡辅助
//
// 纯 DOM + CSS 变换（零画布截图对齐风险、全分辨率 60fps）：
// - 离开 /machine/ → 二级页：当前选中的纸页从纸叠中向上抽出，背后纸叠与页签轻退，再无缝跳页；
// - 抵达 /generals/：三张变体档案卡先叠在桌面正中，随即像摊开三折卷宗一样向左右舒展落位；
// - 返回 /generals/ → /machine/：三张卡向正中收拢归卷，抵达首页后顺势落回纸叠顶层。

const KEY = 'aob-dossier-transit';
const MAX_AGE = 4000;
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export function consumeDossierTransit(expectedMode) {
  const html = document.documentElement;
  let info = null;
  try {
    const raw = sessionStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && Date.now() - Number(parsed.ts || 0) < MAX_AGE) {
        if (!expectedMode || parsed.mode === expectedMode) {
          info = parsed;
          sessionStorage.removeItem(KEY);
        }
      } else {
        sessionStorage.removeItem(KEY);
      }
    }
  } catch {}

  // 首帧极短纸底过渡，消除跨页白闪且不拖慢摊牌节奏
  if (html.dataset.transit) {
    requestAnimationFrame(() => {
      html.classList.add('transit-fade');
      setTimeout(() => {
        delete html.dataset.transit;
        html.classList.remove('transit-fade');
      }, 115);
    });
  }
  return reduced() ? null : info;
}

export function leaveWithDossier(url, {rootEl, className, mode, duration = 310}) {
  if (!url) return;
  if (reduced() || !rootEl) {
    location.href = url;
    return;
  }
  rootEl.classList.add(className);
  let navigated = false;
  const go = () => {
    if (navigated) return;
    navigated = true;
    try {
      sessionStorage.setItem(KEY, JSON.stringify({mode, ts: Date.now()}));
    } catch {}
    location.href = url;
    // 若用户中断导航，兜底恢复页面状态
    setTimeout(() => rootEl.classList.remove(className), 1400);
  };
  setTimeout(go, duration);
}

export function onPlainClick(el, handler) {
  if (!el) return;
  el.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (el.target === '_blank') return;
    handler(e, el);
  });
}

// 兼容浏览器前进/后退（bfcache）时彻底清理过渡类与遮罩
addEventListener('pageshow', () => {
  const html = document.documentElement;
  delete html.dataset.transit;
  html.classList.remove('transit-fade');
  document.querySelectorAll('.pulling-out, .collecting, .tucking-in, .enter, .deal').forEach((el) => {
    el.classList.remove('pulling-out', 'collecting', 'tucking-in');
  });
});
