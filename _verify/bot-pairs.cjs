const {playDuel}=require("../tools/arena.cjs");
const fs=require("fs");
const R="web/classic/bots/";
const roster=JSON.parse(fs.readFileSync("web/classic/roster.json","utf8"));
const ex=(id)=>({id,name:id,code:fs.readFileSync(R+id+".js","utf8"),kind:"exhibition"});
(async()=>{
  const ids=roster.map(r=>r.id);
  let win=0,draw=0,n=0;
  const pairs=[];
  for(let i=0;i<ids.length;i++)for(let j=i+1;j<ids.length;j++)pairs.push([ids[i],ids[j]]);
  const sample=pairs.filter((_,i)=>i%7===0).slice(0,24);
  for(const [b,r] of sample){
    const m=await playDuel({rules:"standard",blue:ex(b),red:ex(r),seed:12010,maxTurns:600});
    n++;
    const d=/平/.test(m.result);
    if(d)draw++;else win++;
    console.log("  "+(d?"平":"胜")+" "+b.padEnd(18)+" vs "+r.padEnd(18)+" "+m.result);
  }
  console.log("\n600 回合 "+n+" 局：胜 "+win+" / 平 "+draw+"  平局率 "+(draw/n*100).toFixed(0)+"%");
})();
