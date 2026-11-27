/* 蛐蛐场 · 全站顶栏与主题。
 *
 * 用法：页面里放一个 <div id="site-bar" data-game="maze"></div>，再引入本文件。
 * data-game 决定哪个游戏高亮（generals / tanks / maze / home）。
 * 主题键沿用经典场的 localStorage['aob-theme']（paper / ink / system）。
 */
(function () {
  'use strict';

  const KEY = 'aob-theme';
  const root = document.documentElement;
  const read = () => { try { return localStorage.getItem(KEY) || 'paper'; } catch { return 'paper'; } };
  const apply = (t) => {
    const dark = t === 'ink' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    root.dataset.theme = dark ? 'ink' : 'paper';
    document.dispatchEvent(new CustomEvent('site-theme', {detail: {dark}}));
  };
  apply(read());

  const GAMES = [
    {id: 'generals', name: '将军棋', href: '/generals/'},
    {id: 'tanks', name: '坦克大战', href: '/tanks/'},
    {id: 'maze', name: '迷宫坦克', href: '/maze/'},
  ];

  function render(host) {
    const current = host.dataset.game || '';
    host.outerHTML = `
<header class="site-bar">
  <div class="site-bar-inner">
    <a class="site-brand" href="/" aria-label="蛐蛐场首页">
      <span class="brand-mark" aria-hidden="true"><i></i><i></i></span>蛐蛐场<small>ARENA OF BIAS</small>
    </a>
    <nav class="site-nav" aria-label="游戏">
      ${GAMES.map((g) => `<a href="${g.href}" data-game="${g.id}"${g.id === current ? ' aria-current="page"' : ''}><span class="dot"></span>${g.name}</a>`).join('')}
    </nav>
    <div class="site-tools">
      <a class="hide-narrow" href="/classic/?tutorial=1">新手教学</a>
      <a class="hide-narrow" href="https://github.com/kme7kme7-prog/cricket-arena" rel="noreferrer">源码</a>
      <button class="theme-toggle" type="button" aria-label="切换纸面与墨色主题" title="切换主题"></button>
    </div>
  </div>
</header>`;
    const btn = document.querySelector('.site-bar .theme-toggle');
    const label = () => { btn.textContent = root.dataset.theme === 'ink' ? '☾' : '☀'; };
    label();
    btn.addEventListener('click', () => {
      // 老页面（坦克/将军棋/天梯/四人/观赛）自己的主题按钮还在（隐藏的 #theme），
      // 它的处理函数会顺带重画画布。有它就转交给它，避免两边各切一次。
      const legacy = document.getElementById('theme');
      if (legacy) {
        legacy.click();
        apply(root.dataset.theme === 'ink' ? 'ink' : 'paper');
      } else {
        const next = root.dataset.theme === 'ink' ? 'paper' : 'ink';
        try { localStorage.setItem(KEY, next); } catch { /* 隐私模式 */ }
        apply(next);
      }
      label();
    });
  }

  const mount = () => { const host = document.getElementById('site-bar'); if (host) render(host); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
