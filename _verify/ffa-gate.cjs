// 四人混战 · 后端闸门（仅本地使用，不进产品路径）。
// 真跑一局四人局 + 起服务 + 打三个接口，把结论写到 stdout。
// 用法：node _verify/ffa-gate.cjs [port]
const path = require('node:path');
const {spawn} = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.argv[2] || 8124);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const ffa = require(path.join(ROOT, 'tools', 'ffa-arena.cjs'));
  const out = {steps: []};
  const step = (name, data) => out.steps.push({name, ...data});

  // 1. 真跑一局，四位官方教练，跑满 600 回合。
  const bots = ffa.loadFfaRoster();
  const coaches = bots.filter((b) => b.kind === 'coach');
  if (coaches.length !== 4) throw new Error('官方四人教练不是 4 位：' + coaches.length);

  const t0 = Date.now();
  const match = await ffa.playFfa({seats: ffa.permutationFor(coaches, 0), seed: 11, maxTurns: 600, rotation: 0});
  step('playFfa', {
    turns: match.turns,
    winner: match.winner,
    result: match.result,
    stopReason: match.stopReason,
    faults: match.faults,
    frames: match.frames.length,
    stride: match.stride,
    ms: Date.now() - t0,
    seats: match.seats.map((s) => ({name: s.name, rank: s.rank, land: s.land})),
    ok: match.faults.every((f) => f === 0) && match.turns > 0 && match.frames.length > 1,
  });

  // 每局都必须分出高下（或按领地排名），并且四个名次都得被赋值。
  const ranks = match.seats.map((s) => s.rank).sort();
  step('ranking', {ranks, ok: ranks.join(',') === '1,2,3,4'});

  // 2. 席位轮换：24 个排列必须各不同，且都包含四个 id。
  const perms = Array.from({length: 24}, (_, i) => ffa.permutationFor(coaches, i).map((b) => b.id).join(','));

  // 但「排列互不相同」不足以证明轮换公平：如果一个位置被钉死，
  // 24 个排列仍然各不相同，只是某个选手永远坐同一个席位。
  // 所以还要验每个选手在每个席位上的出现次数相等。
  const seatCounts = {};
  for (let i = 0; i < 24; i++) {
    ffa.permutationFor(coaches, i).forEach((b, seat) => {
      seatCounts[b.id] ||= [0, 0, 0, 0];
      seatCounts[b.id][seat]++;
    });
  }
  const balanced = coaches.every((b) => (seatCounts[b.id] || []).every((n) => n === 6));
  const everySeat = coaches.every((b) => (seatCounts[b.id] || []).every((n) => n > 0));

  step('rotation', {
    unique: new Set(perms).size,
    allPermutations: new Set(perms).size === 24,
    balanced,
    seatCounts,
    ok: new Set(perms).size === 24 && perms.every((p) => p.split(',').length === 4) && balanced && everySeat,
  });

  // 3. 动作归一：五整数、四元素、越界、垃圾 都要落到预期。
  const cases = [
    {in: null, want: true, action: null, why: '等待'},
    {in: [0, 3, 4, 1, 1], want: true, action: [3, 4, 1, true], why: '现代五整数'},
    {in: [1, 0, 0, 0, 0], want: true, action: null, why: '现代显式等待'},
    {in: [3, 4, 1, true], want: true, action: [3, 4, 1, true], why: '旧版四元素'},
    {in: [3, 4, 1, false], want: true, action: [3, 4, 1, false], why: '旧版四元素不全军'},
    {in: [3, 4, 1, 1], want: false, action: null, why: '跳过必须是 boolean'},
    {in: [0, 3, 4, 9, 0], want: false, action: null, why: '方向越界'},
    {in: [0, 3, 4, 1, 2], want: false, action: null, why: 'split 越界'},
    {in: 'nope', want: false, action: null, why: '不是数组'},
    {in: [0, 3, 4], want: false, action: null, why: '元素个数不对'},
  ];
  const norm = cases.map((c) => {
    const got = ffa.toCoreAction(c.in);
    return {why: c.why, want: c.want, got: got.ok, action: got.action, pass: got.ok === c.want};
  });
  step('actionNormalisation', {cases: norm, ok: norm.every((c) => c.pass)});

  // 4. 榜单：把刚跑的一局存进内存里的 store，看分数与形状。
  const fake = {
    matches: [{
      id: 'gate1',
      rules: match.rules,
      seed: match.seed,
      at: new Date().toISOString(),
      turns: match.turns,
      msPerTurn: match.msPerTurn,
      rated: true,
      seats: match.seats.map((s) => ({name: s.name, id: s.id, seat: s.seat, rank: s.rank})),
      frames: [],
    }],
  };
  const standings = ffa.ffaStandings(fake.matches);
  const shapeOk = standings.length === 4 && standings.every((r) =>
    typeof r.elo === 'number' && typeof r.played === 'number' &&
    typeof r.wins === 'number' && typeof r.draws === 'number' && typeof r.losses === 'number' &&
    typeof r.avg_rank === 'number' && typeof r.ms_per_turn === 'number' && Number.isInteger(r.rank));
  // 第一名必须拿到正的 Elo 增量（2000 起，赢三家）。
  const winner = standings.find((r) => r.name === match.seats.find((s) => s.rank === 1).name);
  step('standings', {
    rows: standings.map((r) => ({rank: r.rank, name: r.name, elo: r.elo, played: r.played,
      wdl: r.wins + '/' + r.draws + '/' + r.losses, avg_rank: Number(r.avg_rank.toFixed(2)), ms: r.ms_per_turn})),
    shapeOk,
    winnerAboveStart: winner.elo > 2000,
    ok: shapeOk && winner.elo > 2000,
  });

  // 5. 起真服务，打四个接口。
  const server = spawn(process.execPath, [path.join(ROOT, 'tools', 'arena.cjs')], {
    cwd: ROOT,
    env: {...process.env, PORT: String(PORT), HOST: '127.0.0.1'},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d));
  server.stderr.on('data', (d) => (serverLog += d));

  const base = 'http://127.0.0.1:' + PORT;
  const get = async (p, init) => {
    const r = await fetch(base + p, init);
    const text = await r.text();
    let body = null;
    try {
      body = JSON.parse(text);
    } catch {}
    return {status: r.status, body, bytes: text.length};
  };

  try {
    for (let i = 0; i < 40; i++) {
      try {
        await fetch(base + '/api/ffa');
        break;
      } catch {
        await wait(250);
      }
    }

    const ffaGet = await get('/api/ffa');
    step('GET /api/ffa', {
      status: ffaGet.status,
      keys: Object.keys(ffaGet.body || {}),
      standingsCount: (ffaGet.body?.standings || []).length,
      note: ffaGet.body?.note,
      rules: ffaGet.body?.rules,
      ok: ffaGet.status === 200 && Array.isArray(ffaGet.body?.standings),
    });

    const noReplay = await get('/api/ffa/replay');
    step('GET /api/ffa/replay (server)', {
      status: noReplay.status,
      frames: (noReplay.body?.frames || []).length,
      message: noReplay.body?.message,
      // 这一条只约束「不再 404、一定是 200 + 合法帧数组」。空库时的提示文案
      // 由下面空 store 那一步单独验，因为本机 artifacts 里已经有真对局了。
      ok: noReplay.status === 200 && Array.isArray(noReplay.body?.frames) &&
        (noReplay.body.frames.length > 0 || Boolean(noReplay.body?.message)),
    });

    // 空库时的四人回放：必须 200 并给出原因，不能是 404。
    // 用一个内存里的空 store 直接打 mountFfaApi，不受本机 artifacts 影响。
    const emptyResult = await new Promise((resolve) => {
      const res = {
        statusCode: null,
        headers: null,
        body: null,
        writeHead(code, headers) {
          this.statusCode = code;
          this.headers = headers;
        },
        end(text) {
          this.body = text;
          resolve(this);
        },
      };
      const handled = ffa.mountFfaApi({
        json: (r, code, body) => {
          r.writeHead(code, {'Content-Type': 'application/json'});
          r.end(JSON.stringify(body));
          return true;
        },
        res,
        url: new URL('http://x/api/ffa/replay'),
        store: {matches: [], submissions: []},
        req: {method: 'GET'},
      });
      if (!handled) resolve({statusCode: 'not handled', body: 'null'});
    });
    const emptyBody = JSON.parse(emptyResult.body || 'null');
    step('GET /api/ffa/replay (empty store)', {
      status: emptyResult.statusCode,
      frames: (emptyBody?.frames || []).length,
      message: emptyBody?.message,
      ok: emptyResult.statusCode === 200 && Array.isArray(emptyBody?.frames) &&
        emptyBody.frames.length === 0 && typeof emptyBody.message === 'string' && emptyBody.message.length > 10,
    });

    const manifest = await get('/api/ffa/manifest');
    step('GET /api/ffa/manifest', {
      status: manifest.status,
      core: (manifest.body?.core_sha256 || '').slice(0, 16),
      bots: (manifest.body?.bots || []).length,
      ok: manifest.status === 200 && manifest.body?.core_sha256 ===
        '1b5d7debef3ce563430655a76bd62cad4211bf9b7d1d6cd7575e9a615d3a8e0f',
    });

    // 安排一局，等它落库，再读回放。
    const run = await get('/api/ffa/run', {method: 'POST'});
    step('POST /api/ffa/run', {
      status: run.status,
      accepted: run.body?.accepted,
      seed: run.body?.seed,
      rotation: run.body?.rotation,
      seats: run.body?.seats,
      ok: run.status === 202 && run.body?.accepted === true && Array.isArray(run.body?.seats),
    });

    let replay = null;
    for (let i = 0; i < 60; i++) {
      await wait(500);
      const r = await get('/api/ffa/replay');
      if (r.body?.frames?.length) {
        replay = r;
        break;
      }
    }
    step('GET /api/ffa/replay (after run)', {
      status: replay?.status ?? null,
      frames: replay?.body?.frames?.length ?? 0,
      width: replay?.body?.width,
      turns: replay?.body?.turns,
      result: replay?.body?.result,
      seats: (replay?.body?.seats || []).map((s) => s.name + '@' + s.seat),
      ok: Boolean(replay && replay.body.frames.length > 1 && replay.body.width === 18),
    });

    const after = await get('/api/ffa');
    step('GET /api/ffa (after run)', {
      played: (after.body?.standings || []).reduce((m, r) => Math.max(m, r.played || 0), 0),
      ok: (after.body?.standings || []).some((r) => r.played > 0),
    });

    // 双人那条线没被碰坏。
    const elo = await get('/api/elo');
    step('GET /api/elo (regression)', {status: elo.status, standings: (elo.body?.standings || []).length, ok: elo.status === 200});
  } finally {
    server.kill();
    await wait(400);
  }

  out.serverLog = serverLog.trim().split('\n').slice(0, 6);
  out.verdict = out.steps.every((s) => s.ok !== false) ? 'PASS' : 'FAIL';
  out.failed = out.steps.filter((s) => s.ok === false).map((s) => s.name);
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = out.verdict === 'PASS' ? 0 : 1;
}

main().catch((e) => {
  console.log(JSON.stringify({verdict: 'FAIL', error: e.message, stack: e.stack}, null, 2));
  process.exitCode = 1;
});
