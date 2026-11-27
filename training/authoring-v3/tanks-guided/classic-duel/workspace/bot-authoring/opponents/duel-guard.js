// duel-guard：守在己方基地前，雷达警报时迎击并做单步躲弹。入门档陪练。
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
  const base = state.base;
  // 靠近基地的子弹：垂直于弹向挪一格。
  const shots = (state.baseRadar && state.baseRadar.bullets) || [];
  for (const b of shots) {
    if (Math.abs(b.x - me.x) <= 3 || Math.abs(b.y - me.y) <= 3) {
      const dodge = (b.dir === 0 || b.dir === 2) ? (me.x < 12 ? 'right' : 'left') : (me.y < 12 ? 'down' : 'up');
      if (free(state.map, me.x + DD[DIRS.indexOf(dodge)][0], me.y + DD[DIRS.indexOf(dodge)][1]))
        return {move: dodge, fire: false, intent: 'retreat'};
    }
  }
  const foe = (state.baseRadar && state.baseRadar.tanks[0]) || state.radar.tanks[0];
  if (foe) {
    const dx = foe.x - me.x, dy = foe.y - me.y;
    if (Math.abs(dx) <= 1 || Math.abs(dy) <= 1)
      return {move: Math.abs(dx) <= 1 ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left'),
        fire: me.fireCooldown <= 0, intent: 'defend'};
    const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
    return {move: free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
      fire: false, intent: 'defend'};
  }
  // 回到基地正前方。
  const tx = base.x, ty = base.y < 13 ? base.y + 6 : base.y - 8;
  const dx = tx - me.x, dy = ty - me.y;
  const move = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy !== 0 ? (dy > 0 ? 'down' : 'up') : 'stay');
  return {move: move !== 'stay' && free(state.map, me.x + DD[DIRS.indexOf(move)][0], me.y + DD[DIRS.indexOf(move)][1]) ? move : 'stay',
    fire: false, intent: 'defend'};
}
