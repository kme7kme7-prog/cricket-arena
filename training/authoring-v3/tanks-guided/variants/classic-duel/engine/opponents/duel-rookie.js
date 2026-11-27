// duel-rookie：慢反应随机游走 + 直线开火。入门档陪练。
const DIRS = ['up','right','down','left'];
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
let mem = null;
function laneSteel(map,me,tx,ty){
  if(Math.abs(tx-me.x)<=1){
    const y0=Math.min(me.y,ty)+2,y1=Math.max(me.y,ty);
    for(let y=y0;y<y1;y++)for(let x=me.x;x<=me.x+1;x++)if(map[y]&&map[y][x]===2)return true;
  }else if(Math.abs(ty-me.y)<=1){
    const x0=Math.min(me.x,tx)+2,x1=Math.max(me.x,tx);
    for(let x=x0;x<x1;x++)for(let y=me.y;y<=me.y+1;y++)if(map[y]&&map[y][x]===2)return true;
  }else return true;
  return false;
}
function decide(state) {
  if (!mem || state.tick < mem.tick) mem = {tick:-1, move:'stay', hold:0, aim:0};
  mem.tick = state.tick;
  const me = state.self;
  // 每 14 拍才换一次主意。
  if (mem.hold <= 0) {
    mem.hold = 14 + (state.random & 15);
    mem.move = DIRS[(state.random >>> 4) & 3];
    mem.aim = state.random & 3;
  }
  mem.hold--;
  // 撞到障碍就提前换向。
  const [dx, dy] = DD[DIRS.indexOf(mem.move)];
  const nx = me.x + dx, ny = me.y + dy;
  const ok = nx >= 0 && ny >= 0 && nx + 1 < 26 && ny + 1 < 26 &&
    state.map[ny][nx] === 0 && state.map[ny][nx + 1] === 0 && state.map[ny + 1][nx] === 0 && state.map[ny + 1][nx + 1] === 0;
  if (!ok) { mem.hold = 0; }
  const foe = state.radar.tanks[0];
  let fire = false;
  if (foe && me.fireCooldown <= 0) {
    // 只在同列/同行粗线上开火。
    fire = Math.abs(foe.x - me.x) <= 1 || Math.abs(foe.y - me.y) <= 1;
    if (fire) mem.move = Math.abs(foe.x - me.x) <= 1 ? (foe.y > me.y ? 'down' : 'up') : (foe.x > me.x ? 'right' : 'left');
  }
  return {move: ok ? mem.move : 'stay', fire, intent: 'advance'};
}
