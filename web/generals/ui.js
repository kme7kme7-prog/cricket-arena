// 将军棋变体选择页：把 /api/games 的数字填进三张卡。
//
// 这一页不复制任何计分逻辑：数字全部来自 /api/games，点进去之后各自页面
// 用各自的端点（/api/state、/api/ffa、/api/elo）。所以三个变体永远同源。
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);

  async function load() {
    // 主题：与全站同一个 localStorage 键。
    const themeBtn = $('theme');
    if (themeBtn) {
      themeBtn.addEventListener('click', () => {
        const ink = document.documentElement.dataset.theme === 'ink';
        document.documentElement.dataset.theme = ink ? 'paper' : 'ink';
        try {
          localStorage.setItem('aob-theme', ink ? 'paper' : 'ink');
        } catch {}
      });
    }

    try {
      const r = await fetch('/api/games', {signal: AbortSignal.timeout(12000)});
      if (!r.ok) throw Error('返回 ' + r.status);
      const data = await r.json();
      const generals = (data.games || []).find((g) => g.id === 'generals');
      if (!generals) throw Error('注册表里没有将军棋');

      const modes = Array.isArray(generals.modes) ? generals.modes : [];
      const byId = new Map(modes.map((m) => [m.id, m]));

      for (const id of ['standard', 'ffa', 'supply']) {
        const mode = byId.get(id);
        const entrants = document.querySelector(`[data-stat="${id}-entrants"]`);
        const matches = document.querySelector(`[data-stat="${id}-matches"]`);
        // 拿不到就留「—」：0 和「不知道」是两件事，不能混。
        if (entrants) entrants.textContent = mode && Number.isFinite(mode.entrants) ? String(mode.entrants) : '—';
        if (matches) matches.textContent = mode && Number.isFinite(mode.played) ? String(mode.played) : '—';
      }

      if ($('stat-entrants')) {
        $('stat-entrants').textContent = Number.isFinite(generals.entrants) ? String(generals.entrants) : '—';
      }
      if ($('stat-matches')) {
        $('stat-matches').textContent = Number.isFinite(generals.matches) ? String(generals.matches) : '—';
      }
      if ($('foot-state')) {
        $('foot-state').textContent = `本地观赛室 · 已记录 ${data.totalMatches ?? 0} 场对局`;
      }
    } catch (error) {
      if ($('foot-state')) $('foot-state').textContent = '本地服务没有响应，先运行 node tools/arena.cjs';
      for (const el of document.querySelectorAll('[data-stat]')) el.textContent = '—';
    }
  }

  load();
})();
