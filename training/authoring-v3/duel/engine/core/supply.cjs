'use strict';
const core=require('./internal.cjs');
function suppliedCells(state,seat){
 const marked=new Uint8Array(state.owner.length),queue=new Int32Array(state.owner.length);let end=0;
 for(let i=0;i<state.owner.length;i++)if(state.isGeneral[i]&&state.owner[i]>=0&&(seat===undefined||state.owner[i]===seat)){marked[i]=1;queue[end++]=i;}
 for(let start=0;start<end;start++){const index=queue[start],row=Math.floor(index/state.W),col=index%state.W;for(const [dr,dc] of core.DIRS){const r=row+dr,c=col+dc;if(r<0||r>=state.H||c<0||c>=state.W)continue;const next=r*state.W+c;if(marked[next]||state.owner[next]!==state.owner[index])continue;marked[next]=1;queue[end++]=next;}}
 return marked;
}
function observe(state,seat){const observation=core.observe(state,seat),supplied=suppliedCells(state,seat),H=state.H,W=state.W,rows=new Array(H);for(let r=0;r<H;r++){const row=rows[r]=new Array(W),start=r*W;for(let c=0;c<W;c++)row[c]=supplied[start+c]===1;}observation.supplied_own_cells=rows;return observation;}
function step(state,actions){core.tick(state,actions,suppliedCells);}
function frame(state){return core.frame(state,suppliedCells(state));}
module.exports={createGame:core.gameFromGrid,observe,step,frame};

