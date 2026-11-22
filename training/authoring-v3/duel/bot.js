'use strict';
function reset(){}
function act(o){
 const H=o.armies.length,W=o.armies[0].length,dirs=[[-1,0],[1,0],[0,-1],[0,1]];let best=null,score=-1;
 for(let r=0;r<H;r++)for(let c=0;c<W;c++)if(o.owned_cells[r][c]&&o.armies[r][c]>1)for(let d=0;d<4;d++){
  const nr=r+dirs[d][0],nc=c+dirs[d][1];if(nr<0||nr>=H||nc<0||nc>=W||o.mountains[nr][nc]||o.structures_in_fog[nr][nc]||o.owned_cells[nr][nc])continue;
  const move=o.armies[r][c]-1;if(move<=o.armies[nr][nc])continue;
  const own=move-o.armies[nr][nc]+(o.generals[nr][nc]&&o.opponent_cells[nr][nc]?10000:o.opponent_cells[nr][nc]?100:0);
  if(own>score){score=own;best=[0,r,c,d,0];}
 }
 return best||[1,0,0,0,0];
}
module.exports={reset,act};
