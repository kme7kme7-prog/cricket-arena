import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {root} from './common.mjs';
const [run, digest] = process.argv.slice(2);
const {load, archive} = await import(pathToFileURL(path.join(root, 'engine/match.mjs')));
const ctx = load(run, digest);
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = ctx.p.jobs.map(job => {
  const attempt = path.join(run, job.id);
  if (!fs.existsSync(attempt)) return {job, fault: 'missing'};
  const receipt = path.join(attempt, 'exit.json');
  if (!fs.existsSync(receipt)) return {job, fault: 'unconfirmed-child-exit'};
  const exit = readJson(receipt);
  if (exit.code !== 0 || exit.timed || exit.signal || exit.error) {
    return {job, fault: exit.timed ? 'match-deadline' : 'child-failure'};
  }
  try { return {job, result: archive(attempt, ctx, job, exit)}; }
  catch (error) { return {job, fault: 'invalid-receipt-or-replay', detail: error.message}; }
});
console.log(JSON.stringify({rows}));
