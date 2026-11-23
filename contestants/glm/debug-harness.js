'use strict';
// 本地调试 harness：bot vs 内置教练，打印前 N 回合局面
const path = require('path');
const core = require(path.join(__dirname, 'training/core/standard.js'));
const {opponents, referenceAction} = require(path.join(__dirname, 'training/opponents.js'));
const maps = require(path.join(__dirname, 'training/maps.json'));
const botSrc = require('fs').readFileSync(path.join(__dirname, 'bot.js'), 'utf8');
const botMod = {exports: {}};
new Function('module', 'exports', botSrc)(botMod, botMod.exports);
const bot = botMod.exports;

const oppId = process.argv[2] || 'expansion';
const seat = Number(process.argv[3] || 0);
const opp = opponents.find(o => o.id === oppId);
const map = maps.maps.find(m => m.seed === opp.seed);
const state = core.createGame(map.grid);
const dumpFrom = Number(process.argv[4] || 0);
const dumpTo = Number(process.argv[5] || 0);
bot.reset && bot.reset();
let turn = 0;
while (state.turn < 1800 && state.winner < 0) {
  const ob = core.observe(state, seat);
  let action;
  try { action = bot.act(ob); } catch (e) { console.error('act err turn ' + state.turn + ': ' + e.stack); break; }
  const other = referenceAction(opp, core.observe(state, 1 - seat));
  const actions = seat === 0 ? [action, other] : [other, action];
  core.step(state, actions);
  turn++;
  if (state.turn >= dumpFrom && state.turn <= dumpTo) {
    const p = core.observe(state, seat);
    console.error('t=' + state.turn + ' land=' + p.owned_land_count + '/' + p.opponent_land_count + ' army=' + p.owned_army_count + '/' + p.opponent_army_count + ' act=' + JSON.stringify(action));
  }
}
console.error('end t=' + state.turn + ' winner=' + state.winner + ' (me=' + seat + ')');
