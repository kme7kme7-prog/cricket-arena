// duel-tactician：多步 BFS 寻路 + 子弹危险场规避 + 攻防切换。强敌档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
// 子弹 3 拍危险场：弹道上 9 格内视作危险。
function danger(map,bullets,x,y){
  for(const b of bullets){
    const d=DD[b.dir];
    for(let k=0;k<9;k++){
      const bx=b.x+d[0]*k*3,by=b.y+d[1]*k*3;
      if(bx<0||by<0||bx>25||by>25)break;
      if(Math.abs(bx-x)<=2&&Math.abs(by-y)<=2)return true;
    }
  }
  return false;
}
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
  if (!mem || state.tick < mem.tick) mem = {tick:-1};
  mem.tick = state.tick;
  const me = state.self;
  const foe = state.radar.tanks[0];
  const baseHit = state.base.hp < state.base.maxHp || (state.baseRadar && state.baseRadar.tanks.length);
  // 1) 危险场规避优先。
  if (danger(state.map, state.radar.bullets, me.x, me.y)) {
    for (const mv of DIRS) {
      const nx = me.x + DD[DIRS.indexOf(mv)][0], ny = me.y + DD[DIRS.indexOf(mv)][1];
      if (free(state.map, nx, ny) && !danger(state.map, state.radar.bullets, nx, ny))
        return {move: mv, fire: false, intent: 'retreat'};
    }
  }
  // 2) 基地遇袭/血量被削：回防。
  if (baseHit) {
    const tx = state.base.x, ty = state.base.y < 13 ? state.base.y + 6 : state.base.y - 8;
    const step = bfs(state.map, me.x, me.y, tx, ty);
    const inv = (state.baseRadar && state.baseRadar.tanks[0]) || null;
    if (inv && (Math.abs(inv.x - me.x) <= 1 || Math.abs(inv.y - me.y) <= 1))
      return {move: Math.abs(inv.x - me.x) <= 1 ? (inv.y > me.y ? 'down' : 'up') : (inv.x > me.x ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'defend'};
    if (step >= 0) return {move: DIRS[step], fire: false, intent: 'defend'};
  }
  // 3) 可见敌人：先占炮线，再错位贴脸。
  if (foe) {
    const dx = foe.x - me.x, dy = foe.y - me.y;
    if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1) {
      const facing = (foe.dir === 0 && dy < 0) || (foe.dir === 2 && dy > 0) || (foe.dir === 3 && dx > 0) || (foe.dir === 1 && dx < 0);
      if (facing && me.invincibleTicks <= 0) {
        const side = Math.abs(dx) <= 1 ? (me.x < foe.x ? 'left' : 'right') : (me.y < foe.y ? 'up' : 'down');
        const nx = me.x + DD[DIRS.indexOf(side)][0], ny = me.y + DD[DIRS.indexOf(side)][1];
        if (free(state.map, nx, ny)) return {move: side, fire: false, intent: 'flank'};
      }
      return {move: Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'pursue'};
    }
    const step = bfs(state.map, me.x, me.y, foe.x, foe.y);
    if (step >= 0) return {move: DIRS[step], fire: false, intent: 'pursue'};
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    return {move: free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
      fire: false, intent: 'pursue'};
  }
  // 4) 无目标：推进对方基地同排侧射击位。
  const eb = state.enemyBase;
  const ty = eb.y < 13 ? eb.y + 3 : eb.y - 3;
  const step = bfs(state.map, me.x, me.y, eb.x, ty);
  if (step >= 0) return {move: DIRS[step], fire: false, intent: 'advance'};
  if ((Math.abs(eb.x - me.x) <= 1 || Math.abs(eb.y - me.y) <= 1) && !laneSteel(state.map, me, eb.x, eb.y))
    return {move: Math.abs(eb.x - me.x) <= 1 ? (eb.y > me.y ? 'down' : 'up') : (eb.x > me.x ? 'right' : 'left'),
      fire: me.fireCooldown <= 0, intent: 'siege'};
  return {move: 'stay', fire: false, intent: 'hold'};
}
