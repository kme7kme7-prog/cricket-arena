'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const old = require('./upstream/core.cjs');
const roster = require('./roster.json');
const {BotSlot, BotFault} = require('./slots.cjs');

const MASKS = {
  owned: 'owned_cells', opponent: 'opponent_cells', neutral: 'neutral_cells',
  fog: 'fog_cells', mountains: 'mountains', structures_in_fog: 'structures_in_fog',
  castles: 'castles', generals: 'generals',
};
const RULES = {
  generalTrade: false, fogRadius: 1, structureGrowthEvery: 2, landGrowthEvery: 50, diagonalMovement: false,
};

function listEntries(group) {
  if (group !== undefined && !['easy', 'hard', 'classic'].includes(group)) {
    throw new RangeError('Unknown opponent group: ' + group);
  }
  return roster.filter(entry => group === undefined ||
    (entry.kind === 'entry' ? group === 'classic' : entry.group === group)).map(entry => ({...entry}));
}

function getEntry(id) {
  const entry = roster.find(item => item.id === id || item.name === id);
  if (!entry) throw new RangeError('Unknown legacy opponent: ' + id);
  const bytes = fs.readFileSync(path.join(__dirname, 'bots', entry.id + '.js'));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== entry.sha256) throw new Error('Original bytes do not match roster: ' + entry.id);
  return {...entry, bytes, code: new TextDecoder('utf-8', {fatal: true}).decode(bytes)};
}

function projectView(observation, seat, maxTurns) {
  const {armies, timestep: turn} = observation;
  const h = armies.length, w = armies[0].length;
  const view = {
    apiVersion: 'aob-generals-bot/1', rulesVersion: old.VERSION, mode: 'ffa',
    players: 2, maxTurns, rules: {...RULES}, h, w, turn, player: seat,
    armies: armies.flat(),
    land: observation.owned_land_count, army: observation.owned_army_count,
    enemy_land: observation.opponent_land_count, enemy_army: observation.opponent_army_count,
  };
  for (const [key, from] of Object.entries(MASKS)) view[key] = observation[from].flat().map(Boolean);
  view.visible = view.fog.map((fog, i) => !fog && !view.structures_in_fog[i]);
  view.owners = view.visible.map((visible, i) => {
    if (!visible) return -3;
    if (view.mountains[i]) return -2;
    if (view.owned[i]) return seat;
    if (view.opponent[i]) return 1 - seat;
    return -1;
  });
  return view;
}

function translateAction(action, h, w) {
  if (action === null) return null;
  const error = old.actionError(action, {H: h, W: w});
  if (error) throw new BotFault('invalid_action', error);
  const [r, c, dir, split] = action;
  if (![r, c, dir].every(Number.isInteger)) {
    throw new BotFault('invalid_action', '行、列和方向必须为整数');
  }
  return [0, r, c, dir, Number(split)];
}

async function createOpponent(id, {seed, seat, maxTurns = 600, budgetMs = 500}) {
  if (![0, 1].includes(seat) || !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
      !Number.isInteger(maxTurns) || maxTurns < 1 || maxTurns > 5000 ||
      !Number.isInteger(budgetMs) || budgetMs < 1 || budgetMs > 500) {
    throw new RangeError('Invalid legacy seat, seed or budget');
  }
  const {code, bytes: _, ...entry} = getEntry(id);
  const slot = new BotSlot('upstream/bot-worker.mjs');
  try {
    const botSeed = (seed ^ Math.imul(seat + 1, 0x9e3779b9)) >>> 0;
    await slot.request({type: 'init', code, seed: botSeed}, 5000);
  } catch (error) {
    await slot.close();
    throw error;
  }
  return {
    entry,
    async act(observation) {
      const view = projectView(observation, seat, maxTurns);
      const {move} = await slot.request({type: 'act', view, budget: budgetMs}, budgetMs + 50);
      return translateAction(move, view.h, view.w);
    },
    close: () => slot.close(),
  };
}

module.exports = {listEntries, getEntry, projectView, translateAction, createOpponent};
