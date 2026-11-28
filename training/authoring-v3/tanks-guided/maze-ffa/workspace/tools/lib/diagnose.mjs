import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import * as D from '../../engine/driver.mjs';
import {roster, TIERS, root} from './common.mjs';

const tierOf = id => roster().opponents.find(item => item.id === id)?.tier ?? null;
const pct = v => v === null || v === undefined ? '-' : (v * 100).toFixed(1) + '%';
const avg = arr => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

export function collect(dir, stage, targetSha, batchesFn) {
  const out = [];
  for (const row of batchesFn(dir, stage)) {
    if (targetSha && row.report.source_sha256 !== targetSha) continue;
    const batchDir = path.dirname(row.file);
    const replayMap = new Map((row.report.replays || []).map(item => [item.id, item.file]));
    for (const game of row.report.games || []) {
      const seat = (game.seats || []).indexOf('current');
      if (seat < 0) continue;
      let pts = 0, cmp = 0;
      for (let i = 0; i < game.ranks.length; i++) {
        if (i === seat) continue;
        cmp++;
        pts += game.ranks[seat] < game.ranks[i] ? 1 : game.ranks[seat] === game.ranks[i] ? 0.5 : 0;
      }
      const rivals = game.seats.filter(id => id !== 'current');
      const tiers = [...new Set(rivals.map(tierOf).filter(Boolean))];
      const relReplay = replayMap.get(game.id);
      const absReplay = relReplay ? path.join(batchDir, ...relReplay.split('/')) : null;
      let fp = null;
      if (absReplay && fs.existsSync(absReplay)) {
        try {
          const replay = JSON.parse(zlib.gunzipSync(fs.readFileSync(absReplay)).toString('utf8'));
          fp = D.fingerprint(replay, seat);
        } catch {}
      }
      out.push({
        id: game.id, seed: game.requested_seed, size: String(game.size), seat,
        rivals, tier: tiers.length === 1 ? tiers[0] : 'mixed',
        won: game.winner === seat, rank: game.ranks[seat],
        rate: cmp ? pts / cmp : 0, points: pts, comparisons: cmp,
        turns: game.turns, reason: game.reason,
        replay: absReplay ? path.relative(root, absReplay).split(path.sep).join('/') : null,
        fp,
      });
    }
  }
  return out;
}

export function analyzeGames(games, cfg = {}) {
  const byTier = {}, byMap = {}, byRival = {}, byReason = {};
  for (const t of [...TIERS, 'mixed']) byTier[t] = {games: 0, points: 0, comparisons: 0, rate: null};
  for (const g of games) {
    byReason[g.reason || 'unknown'] = (byReason[g.reason || 'unknown'] || 0) + 1;
    for (const [tbl, key] of [[byTier, g.tier], [byMap, g.size]]) {
      tbl[key] ??= {games: 0, points: 0, comparisons: 0, rate: null};
      tbl[key].games++; tbl[key].points += g.points; tbl[key].comparisons += g.comparisons;
    }
    for (const r of g.rivals) {
      byRival[r] ??= {games: 0, points: 0, comparisons: 0, rate: null, tier: tierOf(r)};
      byRival[r].games++; byRival[r].points += g.rate; byRival[r].comparisons += 1;
    }
  }
  for (const tbl of [byTier, byMap, byRival]) {
    for (const b of Object.values(tbl)) b.rate = b.comparisons ? b.points / b.comparisons : null;
  }
  const fps = games.map(g => g.fp).filter(Boolean);
  const fpAvg = key => avg(fps.map(f => f[key]).filter(v => typeof v === 'number' && Number.isFinite(v)));
  const selfByWeapon = {};
  const killedByWeapon = {};
  const killedByBounce = {direct: 0, b1: 0, b2p: 0};
  for (const f of fps) {
    if (f.selfByWeapon && typeof f.selfByWeapon === 'object') {
      for (const [w, n] of Object.entries(f.selfByWeapon)) {
        if (typeof n === 'number' && n > 0) selfByWeapon[w] = (selfByWeapon[w] || 0) + n;
      }
    }
    if (f.killedByWeapon && typeof f.killedByWeapon === 'object') {
      for (const [w, n] of Object.entries(f.killedByWeapon)) {
        if (typeof n === 'number' && n > 0) killedByWeapon[w] = (killedByWeapon[w] || 0) + n;
      }
    }
    if (f.killedByBounce && typeof f.killedByBounce === 'object') {
      killedByBounce.direct += f.killedByBounce.direct || 0;
      killedByBounce.b1 += f.killedByBounce.b1 || 0;
      killedByBounce.b2p += f.killedByBounce.b2p || 0;
    }
  }
  const worstLoss = games.filter(g => !g.won).sort((a, b) => (a.rate - b.rate) || (a.turns - b.turns))[0] || null;
  return {
    games: games.length,
    rate: games.length ? games.reduce((s, g) => s + g.points, 0) / Math.max(1, games.reduce((s, g) => s + g.comparisons, 0)) : null,
    byTier, byMap, byRival, byReason,
    behavior: {
      sample: fps.length,
      fireRate: fpAvg('fireRate'),
      firesPer1k: fpAvg('firesPer1k'),
      moveRate: fpAvg('moveRate'),
      kills: fpAvg('kills'),
      deaths: fpAvg('deaths'),
      zoneHits: fpAvg('zoneHits'),
      enemyBaseDamage: fpAvg('enemyBaseDamage'),
      ownBaseDamage: fpAvg('ownBaseDamage'),
      bounceKills: fpAvg('bounceKills'),
      selfDeaths: fpAvg('selfDeaths'),
      selfByWeapon,
      killedByWeapon,
      killedByBounce,
      timeoutRounds: fpAvg('timeoutRounds'),
      timeoutKillWins: fpAvg('timeoutKillWins'),
    },
    worstLoss,
  };
}

export function narrate(games, cfg = {}, pre = null) {
  if (!games.length) return ['尚无挑战局记录；请先运行 evaluate --stage challenge --sweep version。'];
  const a = pre || analyzeGames(games, cfg);
  const lines = ['诊断：'];
  lines.push('  · 有效挑战 ' + a.games + ' 局，总体得分率 ' + pct(a.rate) +
    '（入门 ' + pct(a.byTier.rookie?.rate) + ' / 进阶 ' + pct(a.byTier.novice?.rate) +
    ' / 中位线 ' + pct(a.byTier.midline?.rate) + ' / 强敌 ' + pct(a.byTier.strong?.rate) + '）');
  const mapText = Object.entries(a.byMap).sort((x, y) => x[0].localeCompare(y[0]))
    .map(([k, v]) => k + ' ' + pct(v.rate)).join('，');
  if (mapText) lines.push('  · 按地图/组别：' + mapText);
  const reasonText = Object.entries(a.byReason || {}).sort((x, y) => y[1] - x[1])
    .map(([k, v]) => k + '=' + v).join('，');
  if (reasonText) lines.push('  · 结束原因分布：' + reasonText);
  const b = a.behavior;
  const isMaze = Array.isArray(D.CAPS) && D.CAPS[0] === 7;
  const unit = isMaze ? '每局(7回合)均' : '场均';
  if (b.sample > 0) {
    const parts = [];
    if (b.fireRate !== null) parts.push('开火率 ' + pct(b.fireRate));
    if (b.moveRate !== null) parts.push('移动率 ' + pct(b.moveRate));
    if (b.kills !== null) parts.push(unit + '击杀 ' + b.kills.toFixed(2));
    if (b.deaths !== null) parts.push(unit + '阵亡 ' + b.deaths.toFixed(2));
    if (b.enemyBaseDamage !== null) parts.push('对敌基地伤害 ' + b.enemyBaseDamage.toFixed(2) + '/5');
    if (b.ownBaseDamage !== null) parts.push('己基地受伤 ' + b.ownBaseDamage.toFixed(2) + '/5');
    if (b.zoneHits !== null && b.zoneHits > 0) parts.push('场均毒圈伤 ' + b.zoneHits.toFixed(2));
    if (b.bounceKills !== null) parts.push(unit + '反弹杀 ' + b.bounceKills.toFixed(2));
    if (b.selfDeaths !== null && b.selfDeaths > 0) {
      const wb = Object.entries(b.selfByWeapon || {}).sort((x, y) => y[1] - x[1]).map(([k, v]) => k + '=' + v).join(', ');
      parts.push(unit + '自爆 ' + b.selfDeaths.toFixed(2) + (wb ? '（累计 ' + wb + '）' : ''));
    }
    if (b.timeoutRounds !== null && b.timeoutRounds > 0) parts.push(unit + '超时平局回合 ' + b.timeoutRounds.toFixed(2));
    if (b.timeoutKillWins !== null && b.timeoutKillWins > 0) parts.push(unit + '超时击杀胜 ' + b.timeoutKillWins.toFixed(2));
    if (b.firesPer1k !== null) parts.push('每存活千拍开火 ' + b.firesPer1k.toFixed(1));
    if (parts.length) lines.push('  · 行为指纹（' + b.sample + ' 局回放）：' + parts.join('，'));
    const kw = Object.entries(b.killedByWeapon || {}).sort((x, y) => y[1] - x[1]).map(([k, v]) => k + '=' + v).join(', ');
    const kb = b.killedByBounce || {};
    const kbTotal = (kb.direct || 0) + (kb.b1 || 0) + (kb.b2p || 0);
    if (kw || kbTotal > 0) {
      lines.push('  · 敌杀死因归因（累计）：武器 ' + (kw || '-') +
        (kbTotal > 0 ? ' | 跳数 直射=' + kb.direct + ', 1跳=' + kb.b1 + ', 2+跳=' + kb.b2p : ''));
    }
  }
  const weakRivals = Object.entries(a.byRival)
    .filter(([, v]) => v.games >= 2 && v.rate !== null)
    .sort((x, y) => x[1].rate - y[1].rate).slice(0, 3);
  if (weakRivals.length) {
    lines.push('  · 最弱对局：' + weakRivals.map(([id, v]) => id + '(' + pct(v.rate) + ')').join('、'));
  }
  lines.push('下一步建议：');
  if (b.selfDeaths !== null && b.selfDeaths >= 0.4) {
    lines.push('  · 自爆偏高（场均 ' + b.selfDeaths.toFixed(2) + '），请收紧炮口反弹自检距离与地雷安全半径。');
  }
  if (b.zoneHits !== null && b.zoneHits >= 0.5) {
    lines.push('  · 毒圈扣血偏多（场均 ' + b.zoneHits.toFixed(2) + '），请提前向 safeZone 中心收敛。');
  }
  if (b.ownBaseDamage !== null && b.ownBaseDamage >= 2.5) {
    lines.push('  · 基地受损偏重（场均 ' + b.ownBaseDamage.toFixed(2) + '/5），需加强 baseRadar 预警与回防优先级。');
  }
  if (weakRivals.length) {
    const worst = weakRivals[0][0];
    const focus = D.SEATS === 2 ? 'opponent=' + worst : 'tier=' + (tierOf(worst) || 'strong');
    lines.push('  · 定向回归：node tools/evaluate.mjs --entry <作品> --stage challenge --focus ' + focus);
  }
  if (a.worstLoss?.replay) {
    const extra = typeof D.killSummary === 'function' ? ' --kills' : (' --turn ' + Math.max(0, Math.floor((a.worstLoss.turns || 60) / 2)));
    lines.push('  · 抽查最差败局：node tools/inspect-replay.mjs --replay ' + a.worstLoss.replay + extra + ' --seat ' + a.worstLoss.seat);
  }
  return lines;
}
