// duel-hunter：记忆最后目击位置，沿草区侧接近，预判炮线开火。强敌档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
function grass(map,x,y){for(let dy=0;dy<2;dy++)for(let dx=0;dx<2;dx++)if(map[y+dy]&&map[y+dy][x+dx]===4)return true;return false;}
function bfs(map,sx,sy,tx,ty){
  const seen=new Set([sx+','+sy]),q=[[sx,sy,-1]];
  for(let i=0;i<q.length&&i<4000;i++){
    const [x,y,first]=q[i];
    for(let d=0;d<4;d++){
      const nx=x+DD[d][0],ny=y+DD[d][1];
      if(!free(map,nx,ny)||seen.has(nx+','+ny))continue;
      const f=first<0?d:first;
      if(Math.abs(nx-tx)<=1&&Math.abs(ny-ty)<=1)return f;
      seen.add(nx+','+ny);q.push([nx,ny,f]);
    }
  }
  return -1;
}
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
  if (!mem || state.tick < mem.tick) mem = {tick:-1, seen:null, fireLane:-1};
  mem.tick = state.tick;
  const me = state.self;
  const foe = state.radar.tanks[0];
  if (foe) mem.seen = {x: foe.x, y: foe.y, dir: foe.dir, t: state.tick};
  // 避开将到子弹。
  for (const b of state.radar.bullets) {
    const row = Math.abs(b.x - me.x) <= 2, col = Math.abs(b.y - me.y) <= 2;
    const coming = (b.dir === 0 && b.y > me.y && row) || (b.dir === 2 && b.y < me.y && row) ||
      (b.dir === 3 && b.x > me.x && col) || (b.dir === 1 && b.x < me.x && col);
    if (coming && Math.max(Math.abs(b.x - me.x), Math.abs(b.y - me.y)) < 9) {
      const side = (b.dir === 0 || b.dir === 2) ? (me.x < 12 ? 'right' : 'left') : (me.y < 12 ? 'down' : 'up');
      if (free(state.map, me.x + DD[DIRS.indexOf(side)][0], me.y + DD[DIRS.indexOf(side)][1]))
        return {move: side, fire: false, intent: 'retreat'};
    }
  }
  if (foe) {
    // 预判其下一拍位置是否在炮线上。
    const px = foe.x + DD[foe.dir][0], py = foe.y + DD[foe.dir][1];
    const dx = foe.x - me.x, dy = foe.y - me.y;
    const onLane = !laneSteel(state.map, me, foe.x, foe.y);
    if (onLane && (Math.abs(dx) <= 1 || Math.abs(dy) <= 1 || Math.abs(px - me.x) <= 1 || Math.abs(py - me.y) <= 1)) {
      const want = Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
      return {move: want, fire: me.fireCooldown <= 0, intent: 'pursue'};
    }
    // 未共线：借草丛掩护接近共线。
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    const nx = me.x + DD[DIRS.indexOf(move)][0], ny = me.y + DD[DIRS.indexOf(move)][1];
    if (free(state.map, nx, ny)) return {move, fire: false, intent: grass(state.map, nx, ny) ? 'hold' : 'pursue'};
    const alt = Math.abs(dx) > Math.abs(dy) ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
    if (free(state.map, me.x + DD[DIRS.indexOf(alt)][0], me.y + DD[DIRS.indexOf(alt)][1]))
      return {move: alt, fire: false, intent: 'pursue'};
    return {move: 'stay', fire: false, intent: 'hold'};
  }
  // 失去视野：去最后目击点搜。
  if (mem.seen) {
    const step = bfs(state.map, me.x, me.y, mem.seen.x, mem.seen.y);
    if (step >= 0) return {move: DIRS[step], fire: false, intent: 'pursue'};
    mem.seen = null;
  }
  // 从未目击：压向对方基地正面开阔行。
  const eb = state.enemyBase;
  const ty = eb.y < 13 ? eb.y + 3 : eb.y - 3;
  const step = bfs(state.map, me.x, me.y, eb.x, ty);
  if (step >= 0) return {move: DIRS[step], fire: false, intent: 'advance'};
  return {move: 'stay', fire: false, intent: 'hold'};
}
