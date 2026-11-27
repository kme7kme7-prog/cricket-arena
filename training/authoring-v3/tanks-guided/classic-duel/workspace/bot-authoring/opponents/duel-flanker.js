// duel-flanker：走边路绕开正面炮线，贴着侧边逼近敌后。中位线档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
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
  if (!mem || state.tick < mem.tick) mem = {tick:-1, lane:1};
  mem.tick = state.tick;
  const me = state.self;
  // 敌人在炮线上时先侧移脱离。
  const foe = state.radar.tanks[0];
  if (foe) {
    // 预判：用最近两次目击速度外推提前量。
    let px = foe.x, py = foe.y;
    if (mem.last) {
      const lead = Math.max(Math.abs(foe.x - me.x), Math.abs(foe.y - me.y)) / 3;
      px += Math.max(-4, Math.min(4, (foe.x - mem.last.x) * lead));
      py += Math.max(-4, Math.min(4, (foe.y - mem.last.y) * lead));
    }
    const dx = px - me.x, dy = py - me.y;
    mem.last = {x: foe.x, y: foe.y};
    if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1) {
      // 如果敌人面朝我，横移出炮线再回手。
      const facing = (foe.dir === 0 && dy < 0) || (foe.dir === 2 && dy > 0) || (foe.dir === 3 && dx > 0) || (foe.dir === 1 && dx < 0);
      if (facing) {
        const side = Math.abs(dx) <= 1 ? (me.x < foe.x ? 'left' : 'right') : (me.y < foe.y ? 'up' : 'down');
        if (free(state.map, me.x + DD[DIRS.indexOf(side)][0], me.y + DD[DIRS.indexOf(side)][1]))
          return {move: side, fire: me.fireCooldown <= 0 && Math.abs(me.x - foe.x) < 8 && Math.abs(me.y - foe.y) < 8, intent: 'flank'};
      }
      return {move: Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'pursue'};
    }
  } else mem.last = null;
  // 走边路通道去对方半场。
  const eb = state.enemyBase;
  if ((state.tick & 1023) === 512) mem.lane = 1 - mem.lane;
  const lane = mem.lane ? 2 : 22;
  const ty = eb.y < 13 ? 3 : 21;
  let move;
  if (Math.abs(me.x - lane) > 1) move = me.x < lane ? 'right' : 'left';
  else move = me.y < ty ? 'down' : me.y > ty ? 'up' : (eb.x > me.x ? 'right' : 'left');
  if (free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]))
    return {move, fire: false, intent: 'flank'};
  // 边路被堵：往中路借道。
  const alt = me.x < 12 ? 'right' : 'left';
  return {move: free(state.map, me.x + DD[DIRS.indexOf(alt)][0], me.y + DD[DIRS.indexOf(alt)][1]) ? alt : 'stay',
    fire: me.fireCooldown <= 0, intent: 'flank'};
}
