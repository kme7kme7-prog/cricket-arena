// 纯浏览器本地坦克演武 Web Worker（零服务器请求）
// 支持：
//   mode === 'brawl' ：4 席标准四人混战（A / B / C / D）
//   mode === 'duel'  ：2 席 1v1 兼容对决（A 坐左上角、B 坐右下对角，C / D 置空，22 份现有 bot 100% 原生兼容）

import {
  createBrawl,
  stepBrawl,
  buildBrawlPlayerState,
  snapshotBrawl,
  rankBrawl,
  BRAWL_SIDES,
} from './core/brawl.js';
import {BRAWL_SPAWNS} from './core/brawl-maps.js';
import {normalizeAction} from './core/judge.js';

const SHADOW = [
  'self', 'window', 'globalThis', 'postMessage', 'importScripts', 'fetch',
  'XMLHttpRequest', 'WebSocket', 'indexedDB', 'caches', 'navigator', 'location',
  'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'require', 'process',
];

function compileBot(code) {
  const body = [
    '"use strict";',
    'var module = {exports: {}};',
    'var exports = module.exports;',
    code,
    '\n;return {',
    '  decide: typeof decide === "function" ? decide : (module.exports && typeof module.exports.decide === "function" ? module.exports.decide : null),',
    '  reset: typeof reset === "function" ? reset : null',
    '};',
  ].join('\n');
  const factory = new Function(...SHADOW, body);
  const inst = factory();
  if (!inst || typeof inst.decide !== 'function') {
    throw new Error('未找到 function decide(state)');
  }
  return inst;
}

const codeCache = new Map();
async function fetchBotCode(id) {
  if (codeCache.has(id)) return codeCache.get(id);
  const res = await fetch(`./bots/${encodeURIComponent(id)}.js`);
  if (!res.ok) throw new Error(`拉取 bot ${id} 失败（${res.status}）`);
  const text = await res.text();
  codeCache.set(id, text);
  return text;
}

const stay = () => ({move: 'stay', fire: false});

self.onmessage = async (ev) => {
  const msg = ev.data || {};
  if (msg.type !== 'run') return;
  const started = performance.now();
  try {
    const mode = msg.mode === 'duel' ? 'duel' : 'brawl';
    const mapId = msg.mapId || 'crossroads';
    const seed = (Number(msg.seed) >>> 0) || ((Math.random() * 0x7fffffff) >>> 0) || 7;
    const picked = Array.isArray(msg.seats) ? msg.seats : [];
    const activeSides = mode === 'duel' ? ['A', 'B'] : BRAWL_SIDES;
    if (picked.length !== activeSides.length) {
      throw new Error(`${mode === 'duel' ? '1v1 对决需要 2 辆坦克' : '四人混战需要 4 辆坦克'}`);
    }

    // 并行拉取并编译本局参战 bot
    const sources = await Promise.all(picked.map((p) => fetchBotCode(p.id)));
    const bots = {};
    const seatMeta = {};
    activeSides.forEach((side, i) => {
      seatMeta[side] = picked[i];
      try {
        bots[side] = compileBot(sources[i]);
      } catch (err) {
        bots[side] = {error: String(err?.message || err)};
      }
    });

    const s = createBrawl(mapId, seed);

    // 1v1 兼容层：将 B 移到右下对角（原 D 出生点）实现完全对称开局，C / D 置为离线空席
    if (mode === 'duel') {
      const opp = BRAWL_SPAWNS.D;
      s.spawns = {...s.spawns, B: {...opp}};
      Object.assign(s.tanks.B, {x: opp.x, y: opp.y, dir: opp.dir});
      for (const ghost of ['C', 'D']) {
        Object.assign(s.tanks[ghost], {lives: 0, hp: 0, onField: 0, respawnTicks: 0, invincibleTicks: 0});
        s.scores[ghost].status = 'eliminated';
      }
    }

    const frames = [];
    const events = [];
    const faults = {A: 0, B: 0, C: 0, D: 0};

    const disqualify = (side, reasonText) => {
      Object.assign(s.tanks[side], {lives: 0, hp: 0, onField: 0, respawnTicks: 0, invincibleTicks: 0});
      s.scores[side].status = 'error';
      s.bullets = s.bullets.filter((b) => b.owner !== side);
      events.push({tick: s.tick, kind: 'error', side, text: `${side} 运行异常：${reasonText}`, x: -1, y: -1});
    };

    for (const side of activeSides) {
      if (bots[side]?.error) disqualify(side, bots[side].error);
    }

    // 第 0 拍初始帧，与服务器 match.cjs 格式完全一致（使 render.js 的弹道插值严丝合缝）
    frames.push(snapshotBrawl(s, [], []));
    let end = null;
    while (s.tick < 600) {
      const actions = {A: stay(), B: stay(), C: stay(), D: stay()};
      const k = s.tick % 4;
      const turnOrder = [...BRAWL_SIDES.slice(k), ...BRAWL_SIDES.slice(0, k)];
      for (const side of turnOrder) {
        if (!activeSides.includes(side)) continue;
        if (!s.tanks[side].onField || !bots[side] || bots[side].error) continue;
        try {
          const view = buildBrawlPlayerState(s, side);
          if (mode === 'duel') {
            view.opponents = view.opponents.filter((o) => activeSides.includes(o.id));
            view.scoreboard = view.scoreboard.filter((o) => activeSides.includes(o.id));
          }
          const raw = bots[side].decide(view);
          actions[side] = normalizeAction(raw);
          faults[side] = 0;
        } catch (err) {
          faults[side]++;
          if (faults[side] >= 5) {
            bots[side] = {error: String(err?.message || err)};
            disqualify(side, bots[side].error);
          }
        }
      }

      const stepped = stepBrawl(s, actions);
      for (const e of stepped.events) {
        if (mode === 'duel' && e.kind === 'phase' && e.tick === 0) {
          events.push({...e, text: '双车对决开场：争夺补给，20 秒后开始缩圈'});
        } else {
          events.push(e);
        }
      }
      s.tick++;
      frames.push(snapshotBrawl(s, stepped.frame.brickBreaks || [], stepped.frame.traces || []));
      if (s.tick % 25 === 0) {
        self.postMessage({type: 'progress', tick: s.tick, total: 600});
      }
      if (stepped.end) {
        end = stepped.end;
        break;
      }
    }

    if (!end) {
      const ranking = rankBrawl(s);
      end = {reason: 'ticks', ranking};
    }

    // 整理仅含参战席位的最终名次与结果文案
    const activeRankRows = end.ranking.filter((r) => activeSides.includes(r.id));
    let curRank = 1;
    const seats = activeRankRows.map((row, idx) => {
      if (idx > 0 && row.rank !== activeRankRows[idx - 1].rank) curRank = idx + 1;
      const meta = seatMeta[row.id] || {};
      return {
        side: row.id,
        id: meta.id || row.id,
        name: meta.name || row.id,
        model: meta.model || meta.name || row.id,
        effort: meta.effort || meta.reasoningEffort || '',
        rank: curRank,
        points: row.points,
        kills: row.kills,
        deaths: row.deaths,
        lives: row.lives,
        status: row.status,
      };
    });

    const winners = seats.filter((x) => x.rank === 1 && !['timeout', 'error'].includes(x.status));
    const winLabel = winners.length
      ? `${winners.map((w) => w.name).join('、')} ${winners.length > 1 ? '并列获胜' : '胜出'}`
      : '无有效胜者';
    const elapsedMs = Math.round(performance.now() - started);

    self.postMessage({
      type: 'done',
      replay: {
        ok: true,
        local: true,
        mode,
        id: `local-${mode}-${Date.now().toString(36)}`,
        mapId,
        seed,
        ticks: frames.length,
        elapsedMs,
        result: `本地推演 · 第 ${frames.length} 拍，${winLabel}`,
        seats,
        frames,
        events,
      },
    });
  } catch (err) {
    self.postMessage({type: 'error', error: String(err?.message || err)});
  }
};
