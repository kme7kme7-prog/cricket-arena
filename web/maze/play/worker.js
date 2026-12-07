// 迷宫坦克 · 纯浏览器本地推演 Web Worker（ESM）
// 直接复用 /maze-engine/runner/runner.js 与 /api/maze/bot-source，
// 每个席位通过独立 Blob ESM 模块加载，支持镜像对局且零状态串扰。

import { MatchRunner } from '/maze-engine/runner/runner.js';
import { RULES } from '/maze-engine/engine/engine.js';

async function loadBotFromSource(seatInfo, seatIdx) {
  const res = await fetch(`/api/maze/bot-source?id=${encodeURIComponent(seatInfo.id)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.source) {
    throw new Error(`无法读取 ${seatInfo.name || seatInfo.id} 的 bot 源码（${res.status}）`);
  }
  // 附带席位注释保证同一 bot 镜像上场时生成独立模块实例，不共享模块级变量
  const src = `${data.source}\n// __seat_${seatIdx}_${Date.now()}\n`;
  const blob = new Blob([src], { type: 'text/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    const mod = await import(url);
    if (typeof mod.act !== 'function') {
      throw new Error(`${seatInfo.name || seatInfo.id} 未导出 act(view, seat)`);
    }
    return {
      kind: 'bot',
      name: seatInfo.name || mod.name || seatInfo.id,
      bot: {
        act: mod.act,
        reset: typeof mod.reset === 'function' ? mod.reset : undefined,
      },
    };
  } finally {
    URL.revokeObjectURL(url);
  }
}

self.addEventListener('message', async (ev) => {
  const { id, mode, seed, rounds, seats } = ev.data || {};
  const t0 = performance.now();
  try {
    const players = mode === 'ffa' ? 4 : 2;
    if (!Array.isArray(seats) || seats.length !== players) {
      throw new Error(`需要 ${players} 个出战席位，当前收到 ${seats?.length || 0} 个`);
    }

    self.postMessage({ id, type: 'progress', phase: 'loading', tick: 0, round: 1, rounds });
    const loadedSeats = await Promise.all(seats.map((s, i) => loadBotFromSource(s, i)));

    const cfg = {
      players,
      seed,
      rounds: Number.isInteger(rounds) && rounds > 0 ? rounds : (players === 4 ? 5 : 5),
    };
    const runner = new MatchRunner({
      config: cfg,
      seats: loadedSeats,
      limits: { enforce: false },
      record: true,
      checkpointEvery: 250,
      actEvery: 1,
    });

    const maxCap = cfg.rounds * (RULES.roundMaxTicks + RULES.postRoundTicks + 10) + 10;
    let lastReport = performance.now();
    while (!runner.over && runner.state.tick < maxCap) {
      runner.stepOnce();
      if (runner.state.tick % 120 === 0) {
        const now = performance.now();
        if (now - lastReport >= 60) {
          lastReport = now;
          self.postMessage({
            id,
            type: 'progress',
            phase: 'running',
            tick: runner.state.tick,
            round: runner.state.round,
            rounds: cfg.rounds,
            scores: runner.state.scores.slice(),
          });
        }
      }
    }
    if (!runner.over) throw new Error('对局超过最大拍数上限仍未结束');

    const res = runner.result();
    const replay = runner.replay();
    const elapsedMs = Math.round(performance.now() - t0);

    // 汇总每席位击杀/反弹杀/自爆，与 /maze/watch/ 剧场结构完全一致
    const fight = seats.map(() => ({ kills: 0, bounceKills: 0, selfKills: 0 }));
    for (const e of replay.events || []) {
      if (e.type !== 'kill') continue;
      if (e.killer === e.victim) fight[e.victim].selfKills++;
      else {
        if (fight[e.killer]) {
          fight[e.killer].kills++;
          if (e.weapon === 'bullet' && e.bounces > 0) fight[e.killer].bounceKills++;
        }
      }
    }

    const match = {
      id: `local-${Date.now().toString(36)}`,
      at: new Date().toISOString(),
      mode: players === 4 ? 'ffa' : 'duel',
      seed: res.seed,
      ticks: res.ticks,
      scores: res.scores,
      winner: res.winner,
      roundResults: Array.isArray(res.roundResults) ? res.roundResults : [],
      kills: fight.reduce((a, f) => a + f.kills + f.selfKills, 0),
      playable: true,
      local: true,
      elapsedMs,
      seats: seats.map((s, i) => ({
        id: s.id,
        name: s.name || s.model || s.id,
        model: s.model || s.name || s.id,
        score: res.scores[i],
        fight: fight[i],
      })),
    };

    self.postMessage({ id, type: 'done', payload: { match, replay, elapsedMs } });
  } catch (err) {
    self.postMessage({ id, type: 'error', error: err?.message || String(err) });
  }
});
