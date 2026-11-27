// duel-patrol：中场两点间巡逻，发现敌人就近瞄准开火。入门档陪练。
const DD = [[0,-1],[1,0],[0,1],[-1,0]];
const DIRS = ['up','right','down','left'];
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
  const me = state.self;
  const foe = state.radar.tanks[0];
  if (foe) {
    const dx = foe.x - me.x, dy = foe.y - me.y;
    // 站到与敌人共线的那条炮线上。
    if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1) {
      const move = Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
      return {move, fire: me.fireCooldown <= 0, intent: 'pursue'};
    }
    // 尚未共线：先补距离更长的那条轴。
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    if (free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]))
      return {move, fire: false, intent: 'pursue'};
    return {move: 'stay', fire: false, intent: 'hold'};
  }
  // 巡逻中线。
  const tx = me.x < 12 ? 16 : 8;
  const move = me.x < tx - 1 ? 'right' : me.x > tx ? 'left' : (me.y < 12 ? 'down' : 'up');
  return {move: free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
    fire: false, intent: 'advance'};
}
