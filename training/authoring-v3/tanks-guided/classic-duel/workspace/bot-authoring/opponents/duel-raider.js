// duel-raider：沿通路推进到对方基地并持续开火。中位线档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
function free(map,x,y){return x>=0&&y>=0&&x+1<26&&y+1<26&&(map[y][x]===0||map[y][x]===4)&&(map[y][x+1]===0||map[y][x+1]===4)&&(map[y+1][x]===0||map[y+1][x]===4)&&(map[y+1][x+1]===0||map[y+1][x+1]===4);}
// 4-邻接 BFS（按 2x2 车身占位），返回到目标的第一步方向。
function bfs(map,sx,sy,tx,ty){
  if(sx===tx&&sy===ty)return -1;
  const seen=new Set([sx+','+sy]),q=[[sx,sy,-1]];
  for(let i=0;i<q.length&&i<4000;i++){
    const [x,y,first]=q[i];
    for(let d=0;d<4;d++){
      const nx=x+DD[d][0],ny=y+DD[d][1];
      if(!free(map,nx,ny)||seen.has(nx+','+ny))continue;
      const f=first<0?d:first;
      if(nx===tx&&ny===ty)return f;
      seen.add(nx+','+ny);q.push([nx,ny,f]);
    }
  }
  return -1;
}
// 基地同排的侧射击位：与基地行平行开火。
function sideSpot(map, eb) {
  const ty = eb.y < 13 ? eb.y + 3 : eb.y - 3;
  const cands = [[eb.x, ty], [eb.x - 2, ty], [eb.x + 2, ty], [eb.x - 4, ty], [eb.x + 4, ty]];
  for (const [x, y] of cands) if (free(map, x, y) && !laneSteel(map, {x, y}, eb.x, eb.y)) return [x, y];
  return [eb.x, ty];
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
  const me = state.self;
  const eb = state.enemyBase;
  // 与基地共线就朝它开火（炮弹会沿炮线命中或拆砖）。
  const bdx = eb.x - me.x, bdy = eb.y - me.y;
  if ((Math.abs(bdx) <= 1 || Math.abs(bdy) <= 1) && !laneSteel(state.map, me, eb.x, eb.y)) {
    const move = Math.abs(bdx) <= 1 ? (bdy > 0 ? 'down' : 'up') : (bdx > 0 ? 'right' : 'left');
    return {move, fire: me.fireCooldown <= 0 && eb.hp > 0, intent: 'siege'};
  }
  // 顺手打发现的敌人。
  const foe = state.radar.tanks[0];
  if (foe && (Math.abs(foe.x - me.x) <= 1 || Math.abs(foe.y - me.y) <= 1))
    return {move: 'stay', fire: me.fireCooldown <= 0, intent: 'pursue'};
  const [tx, ty] = sideSpot(state.map, eb);
  const step = bfs(state.map, me.x, me.y, tx, ty);
  if (step >= 0) return {move: DIRS[step], fire: false, intent: 'advance'};
  // 找不到通路：向基地方向拆墙推进。
  const move = Math.abs(bdx) > Math.abs(bdy) ? (bdx > 0 ? 'right' : 'left') : (bdy > 0 ? 'down' : 'up');
  return {move: free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
    fire: me.fireCooldown <= 0, intent: 'siege'};
}
