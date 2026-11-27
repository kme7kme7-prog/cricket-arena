// Node-only helper: load a bot file as an isolated module instance.
// The same file used for two seats gets two separate module instances (each
// import URL carries a unique query string), so module-level state in a bot
// never leaks between seats or between matches.

import { pathToFileURL } from 'node:url';
import path from 'node:path';

let counter = 0;

export async function loadBot(file, seat = 0) {
  const abs = path.resolve(file);
  const url = `${pathToFileURL(abs).href}?seat=${seat}&instance=${++counter}`;
  const mod = await import(url);
  if (typeof mod.act !== 'function') throw new Error(`${file}: bot must export function act(view, seat)`);
  const name = typeof mod.name === 'string' ? mod.name : path.basename(file).replace(/\.m?js$/, '');
  return { name, bot: { act: mod.act, reset: typeof mod.reset === 'function' ? mod.reset : undefined } };
}

export async function loadBots(files) {
  return Promise.all(files.map((f, i) => loadBot(f, i)));
}
