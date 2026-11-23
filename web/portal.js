/* 平台入口：两个游戏，各自的真实数字。
 *
 * 这一页回答的问题只有一个：这里能测什么，现在测出了什么。
 *
 * 数字全部来自 /api/games。拿不到就显示「—」，不编造。
 * 坦克那边还没接好时，卡片仍然可以点进去看说明，但不会假装有榜单。
 */
'use strict';

const el = (id) => document.getElementById(id);
const text = (node, value) => {
  if (node) node.textContent = value;
};

async function getJson(url) {
  const response = await fetch(url, {headers: {accept: 'application/json'}});
  if (!response.ok) throw new Error(`${url} → ${response.status}`);
  return response.json();
}

// 主题沿用经典场的 localStorage 键，两个页面互不打架。
(function theme() {
  const stored = localStorage.getItem('aob-theme') || 'paper';
  document.documentElement.dataset.theme = stored === 'ink' ? 'ink' : '';
  const button = el('theme');
  if (!button) return;
  const label = () => {
    button.textContent = document.documentElement.dataset.theme === 'ink' ? '◑ 墨色' : '◐ 纸面';
  };
  label();
  button.addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'ink' ? 'paper' : 'ink';
    document.documentElement.dataset.theme = next === 'ink' ? 'ink' : '';
    localStorage.setItem('aob-theme', next);
    label();
  });
})();

// 坦克卡片的缩略图：9x9 的小方块，示意战场而不是真画一局。
// 用固定图案，不随时间变化，避免干扰阅读。
function paintMiniBoard(node, pattern) {
  if (!node) return;
  const kindOf = {w: 'wall', b: 'blue', r: 'red', g: 'gold', c: 'city', G: 'general'};
  const cells = [];
  for (const row of pattern) {
    for (const ch of row) {
      const kind = kindOf[ch] || '';
      cells.push(`<i class="${kind}"></i>`);
    }
  }
  node.innerHTML = cells.join('');
}

// 坦克：两辆车从对角推进，中间有碎石。
const TANKS_ART = [
  '....w....',
  '.ww...w..',
  '.w.bb.w..',
  '..bbb..w.',
  'w.bbb.g.w',
  '..bbb....',
  '.w..rr.w.',
  '....rr...',
  '....w....',
];

// 将军棋：两块领地中间隔着山和城，主城在两个角上。
const GENERALS_ART = [
  'GGbbbb...',
  '.bbbb..w.',
  '..bbb.w..',
  '...b..c..',
  '..w..c..w',
  '..c..r...',
  '..w.rrr..',
  '.w..rrrr.',
  '...rrrrGG',
];

async function load() {
  paintMiniBoard(el('mini-tanks'), TANKS_ART);
  paintMiniBoard(el('mini-generals'), GENERALS_ART);
  try {
    const data = await getJson('/api/games');
    const games = Array.isArray(data.games) ? data.games : [];

    const generals = games.find((g) => g.id === 'generals');
    const tanks = games.find((g) => g.id === 'tanks');

    if (generals) {
      text(el('generals-entrants'), String(generals.entrants ?? '—'));
      text(el('generals-matches'), String(generals.matches ?? '—'));

    }
    if (tanks) {
      text(el('tanks-entrants'), String(tanks.entrants ?? '—'));
      text(el('tanks-matches'), String(tanks.matches ?? '—'));
      // 引擎没落地时，卡片仍然可点（看说明），但不假装有数据。
      if (tanks.available === false) {
        const card = el('card-tanks');
        if (card) {
          card.classList.add('pending');
          const enter = card.querySelector('.enter');
          if (enter) enter.textContent = '尚未接入';
        }
      }
    }

    text(el('status'), `已记录 ${data.totalMatches ?? 0} 场对局 · ${data.totalEntrants ?? 0} 份作品`);
  } catch (error) {
    // 后端没起来时不要把页面弄坏，说清楚就行。
    text(el('status'), `本地服务没有响应（${error.message}）。先运行 node tools/arena.cjs。`);
    for (const id of ['generals-entrants', 'generals-matches', 'tanks-entrants', 'tanks-matches']) {
      text(el(id), '—');
    }
  }
}

load();
