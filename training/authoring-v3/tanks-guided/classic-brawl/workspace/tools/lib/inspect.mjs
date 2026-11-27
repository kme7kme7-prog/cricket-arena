import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './common.mjs';

const [run, digest] = process.argv.slice(2);
const {load, archive} = await import(pathToFileURL(path.join(root, 'engine/match.mjs')));
const ctx = load(run, digest);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const readText = file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
const tail = (text, limit = 2400) => text.length <= limit ? text : text.slice(-limit);

function firstMeaningfulLine(text) {
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  return lines.find(line => /技术故障|启动故障|越界|超时|Error|Exception/i.test(line)) || lines[0] || null;
}

function excerptAroundError(text, limit = 1600) {
  if (!text) return null;
  const lines = text.split(/\r?\n/);
  const at = lines.findIndex(line => /技术故障|启动故障|越界|超时|Error|Exception/i.test(line));
  const excerpt = at >= 0
    ? lines.slice(Math.max(0, at - 2), Math.min(lines.length, at + 4)).join('\n')
    : tail(text, limit);
  return tail(excerpt.trim(), limit) || null;
}

function parseSeatTurn(text) {
  let seat = null, turn = null;
  const cn = /席\s*(\d+)(?:\s*回合\s*(\d+))?/.exec(text);
  if (cn) {
    seat = Number(cn[1]);
    if (cn[2] !== undefined) turn = Number(cn[2]);
  }
  if (seat === null) {
    const enSeat = /\bseat\s*(\d+)\b/i.exec(text);
    if (enSeat) seat = Number(enSeat[1]);
  }
  if (turn === null) {
    const cnTurn = /回合\s*(\d+)/.exec(text);
    const enTurn = /\bturn\s*(\d+)\b/i.exec(text);
    if (cnTurn) turn = Number(cnTurn[1]);
    else if (enTurn) turn = Number(enTurn[1]);
  }
  return {seat, turn};
}

function detailKind(fault, text, exit) {
  if (exit?.timed || fault === 'match-deadline') return 'match-deadline';
  if (/heap out of memory|heap limit|ERR_WORKER_OUT_OF_MEMORY/i.test(text)) return 'oom';
  if (text.includes('启动故障')) return 'initialization';
  if (/决策超时|Script execution timed out/i.test(text)) return 'turn-timeout';
  if (/五整数动作越界或编码错误|动作坐标或方向越界|编码错误/.test(text)) return 'illegal-action';
  return fault;
}

function optionalResult(attempt) {
  const file = path.join(attempt, 'result.json');
  if (!fs.existsSync(file)) return null;
  try { return readJson(file); }
  catch (error) { return {parse_error: error.message}; }
}

function failureDetail(fault, attempt, job, exit = null, cause = null) {
  const log = readText(path.join(attempt, 'child.log'));
  const stderrFile = ['stderr.log', 'stderr.txt', 'stderr'].map(name => path.join(attempt, name)).find(fs.existsSync);
  const stderr = stderrFile ? readText(stderrFile) : log;
  const payload = optionalResult(attempt);
  const combined = [payload?.message, payload?.error, payload?.stack, log, stderr, cause?.message]
    .filter(value => typeof value === 'string').join('\n');
  const parsed = parseSeatTurn(combined);
  const payloadError = typeof payload?.error === 'string' ? payload.error : payload?.error?.message;
  const message = payload?.message || payloadError || cause?.message || firstMeaningfulLine(log) ||
    firstMeaningfulLine(stderr) || exit?.error ||
    (exit ? 'child exited code ' + exit.code + (exit.signal ? ' signal ' + exit.signal : '') : 'run artifact missing');
  return {
    kind: detailKind(fault, combined, exit),
    seat: Number.isInteger(payload?.seat) ? payload.seat : parsed.seat,
    turn: Number.isInteger(payload?.turn) ? payload.turn : parsed.turn,
    message: String(message || fault),
    stderrTail: tail(stderr || '', 2400) || null,
    logExcerpt: excerptAroundError(log || stderr || ''),
  };
}

const rows = ctx.p.jobs.map(job => {
  const attempt = path.join(run, job.id);
  if (!fs.existsSync(attempt)) return {job, fault: 'missing', detail: failureDetail('missing', attempt, job)};
  const receipt = path.join(attempt, 'exit.json');
  if (!fs.existsSync(receipt)) {
    return {job, fault: 'unconfirmed-child-exit', detail: failureDetail('unconfirmed-child-exit', attempt, job)};
  }
  const exit = readJson(receipt);
  if (exit.code !== 0 || exit.timed || exit.signal || exit.error) {
    const fault = exit.timed ? 'match-deadline' : 'child-failure';
    return {job, fault, detail: failureDetail(fault, attempt, job, exit)};
  }
  try { return {job, result: archive(attempt, ctx, job, exit)}; }
  catch (error) { return {job, fault: 'invalid-receipt-or-replay', detail: failureDetail('invalid-receipt-or-replay', attempt, job, exit, error)}; }
});
console.log(JSON.stringify({rows}));
