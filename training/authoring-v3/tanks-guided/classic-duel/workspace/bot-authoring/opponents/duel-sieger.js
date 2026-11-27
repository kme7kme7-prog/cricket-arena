// duel-sieger：拆砖打通炮线，压制敌方基地；残命后撤保命。强敌档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
let mem = null;
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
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
  if (!mem || state.tick < mem.tick) mem = {tick:-1, anchor:0};
  mem.tick = state.tick;
  const me = state.self, eb = state.enemyBase, myBase = state.base;
  // 残命收缩：最后一条命回防。
  if (me.lives <= 1) {
    const tx = myBase.x, ty = myBase.y < 13 ? myBase.y + 6 : myBase.y - 8;
    const step = bfs(state.map, me.x, me.y, tx, ty);
    const foe = (state.baseRadar && state.baseRadar.tanks[0]) || state.radar.tanks[0];
    if (foe && (Math.abs(foe.x - me.x) <= 1 || Math.abs(foe.y - me.y) <= 1))
      return {move: Math.abs(foe.x - me.x) <= 1 ? (foe.y > me.y ? 'down' : 'up') : (foe.x > me.x ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'defend'};
    if (step >= 0) return {move: DIRS[step], fire: false, intent: 'retreat'};
  }
  // 站进对基地炮线：保持开火拆砖/压血。优先与基地同排侧射——正面是钢墙。
  const bdx = eb.x - me.x, bdy = eb.y - me.y;
  if ((Math.abs(bdx) <= 1 || Math.abs(bdy) <= 1) && !laneSteel(state.map, me, eb.x, eb.y)) {
    const dir = Math.abs(bdx) <= 1 ? (bdy > 0 ? 'down' : 'up') : (bdx > 0 ? 'right' : 'left');
    return {move: dir, fire: me.fireCooldown <= 0, intent: 'siege'};
  }
  // 敌人贴近就打。
  const foe = state.radar.tanks[0];
  if (foe && (Math.abs(foe.x - me.x) <= 1 || Math.abs(foe.y - me.y) <= 1))
    return {move: 'stay', fire: me.fireCooldown <= 0, intent: 'pursue'};
  // 推进到基地同排的侧射击位（正面钢墙打不动）。
  const ty = eb.y < 13 ? eb.y + 3 : eb.y - 3;
  const step = bfs(state.map, me.x, me.y, eb.x, ty);
  if (step >= 0) return {move: DIRS[step], fire: false, intent: 'advance'};
  // 被墙挡住：朝基地轴拆墙。
  const move = Math.abs(bdx) > Math.abs(bdy) ? (bdx > 0 ? 'right' : 'left') : (bdy > 0 ? 'down' : 'up');
  const nx = me.x + DD[DIRS.indexOf(move)][0], ny = me.y + DD[DIRS.indexOf(move)][1];
  return {move: free(state.map, nx, ny) ? move : 'stay', fire: me.fireCooldown <= 0, intent: 'siege'};
}
