export const COLORS={A:'#ff755f',B:'#63a9ff',C:'#f2c05b',D:'#c38afa'};
export function createBrawlRenderer(canvas){
 const ctx=canvas.getContext('2d');let u=20;
 const circle=(x,y,r,color)=>{ctx.fillStyle=color;ctx.beginPath();ctx.arc(x,y,r,0,Math.PI*2);ctx.fill();};
 const rect=(x,y,w,h,r,color)=>{ctx.fillStyle=color;ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fill();};
 function resize(){const size=Math.round(canvas.getBoundingClientRect().width*Math.min(devicePixelRatio||1,2));if(canvas.width!==size){canvas.width=canvas.height=size;u=size/26;}}
 new ResizeObserver(resize).observe(canvas);resize();
 function ground(map,tick){
  for(let y=0;y<26;y++)for(let x=0;x<26;x++){
   ctx.fillStyle=(x+y)%2?'#101822':'#0d141e';ctx.fillRect(x*u,y*u,u,u);
   const tile=map[y][x],px=x*u,py=y*u;
   if(tile===1){ctx.fillStyle='#975038';ctx.fillRect(px+1,py+1,u-2,u-2);ctx.strokeStyle='#592f28';ctx.lineWidth=1;for(let k=1;k<4;k++){ctx.beginPath();ctx.moveTo(px,py+u*k/4);ctx.lineTo(px+u,py+u*k/4);ctx.stroke();}ctx.strokeRect(px+u/2,py,u/2,u/2);ctx.strokeRect(px,py+u/2,u/2,u/2);}
   if(tile===2){rect(px+1,py+1,u-2,u-2,u*.05,'#647588');ctx.strokeStyle='#a1b3c6';ctx.lineWidth=1;ctx.strokeRect(px+2,py+2,u-4,u-4);circle(px+u*.23,py+u*.23,u*.06,'#c0ceda');circle(px+u*.77,py+u*.77,u*.06,'#26384b');}
   if(tile===3){ctx.fillStyle='#153b58';ctx.fillRect(px,py,u,u);ctx.strokeStyle='#468daa66';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(px,py+u*.4);ctx.lineTo(px+u*.5,py+u*(.4+Math.sin(tick*.12+x)*.1));ctx.lineTo(px+u,py+u*.4);ctx.stroke();}
  }
 }
 function grass(map){
  for(let y=0;y<26;y++)for(let x=0;x<26;x++)if(map[y][x]===4){
   ctx.fillStyle='#20543a88';ctx.fillRect(x*u,y*u,u,u);ctx.strokeStyle='#5fba6977';ctx.lineWidth=u*.1;
   for(let k=0;k<3;k++){ctx.beginPath();ctx.moveTo((x+.18+k*.28)*u,(y+.9)*u);ctx.lineTo((x+.26+k*.25)*u,(y+.2+(x+k)%3*.1)*u);ctx.stroke();}
  }
 }
 function tank(id,t,next,blend,tick){
  const color=COLORS[id];
  if(!t.onField){if(t.lives>0){ctx.globalAlpha=.35;ctx.strokeStyle=color;ctx.lineWidth=1;ctx.strokeRect(t.x*u+3,t.y*u+3,2*u-6,2*u-6);ctx.fillStyle=color;ctx.font=`${u*.7}px Consolas`;ctx.textAlign='center';ctx.fillText((t.respawnTicks/10).toFixed(1),(t.x+1)*u,(t.y+1.25)*u);ctx.globalAlpha=1;}return;}
  const smooth=next?.onField&&next.lives===t.lives&&Math.abs(next.x-t.x)+Math.abs(next.y-t.y)<=1;
  const x=t.x+(smooth?(next.x-t.x)*blend:0),y=t.y+(smooth?(next.y-t.y)*blend:0);
  let angle=t.dir*Math.PI/2;
  if(smooth){let d=next.dir-t.dir;if(d>2)d-=4;if(d<-2)d+=4;angle+=d*Math.PI/2*blend;}
  const cx=(x+1)*u,cy=(y+1)*u;
  ctx.save();ctx.translate(cx,cy);ctx.rotate(angle);
  rect(-u*.91,-u*.8,u*.34,u*1.6,u*.08,'#070b12');rect(u*.57,-u*.8,u*.34,u*1.6,u*.08,'#070b12');
  ctx.strokeStyle='#5f6b7b';ctx.lineWidth=u*.07;
  for(let k=0;k<6;k++){const yy=(-.68+k*.26)*u;ctx.beginPath();ctx.moveTo(-u*.89,yy);ctx.lineTo(-u*.59,yy);ctx.moveTo(u*.59,yy);ctx.lineTo(u*.89,yy);ctx.stroke();}
  rect(-u*.63,-u*.8,u*1.26,u*1.6,u*.13,color);rect(-u*.48,u*.38,u*.96,u*.23,u*.04,'#0004');
  // 炮塔和炮管共用车体中心，不绕独立偏移点旋转。
  rect(-u*.12,-u*1.12,u*.24,u*1.1,u*.04,'#bbc9d7');
  circle(0,0,u*.43,'#0005');circle(0,0,u*.33,color);circle(-u*.08,-u*.09,u*.17,'#ffffff66');ctx.restore();
  if(t.hp===1){for(let k=0;k<3;k++){const age=((tick*.09+k*.33)%1);circle(cx+Math.sin(k*2.6)*u*.25,cy-u*(.1+age),u*(.1+age*.25),`rgba(151,161,179,${(1-age)*.35})`);}}
  if(t.invincibleTicks>0||t.hurtTicks>0){ctx.strokeStyle=t.hurtTicks?'#ffffff':color;ctx.globalAlpha=t.hurtTicks?.9:.55;ctx.lineWidth=u*.1;ctx.beginPath();ctx.arc(cx,cy,u*1.15,0,Math.PI*2);ctx.stroke();ctx.globalAlpha=1;}
  if(t.rapidTicks){ctx.strokeStyle='#f5cb64';ctx.lineWidth=u*.09;ctx.beginPath();ctx.arc(cx,cy,u*1.27,-Math.PI/2,-Math.PI/2+2*Math.PI*t.rapidTicks/80);ctx.stroke();}
  for(let k=0;k<2;k++)rect(cx-u*.8+k*u*.85,cy-u*1.12,u*.75,u*.12,u*.03,k<t.hp?'#73efd0':'#3b4655');
  ctx.font=`bold ${u*.52}px Consolas`;ctx.textAlign='center';ctx.fillStyle=color;ctx.fillText(id,cx,cy+u*1.32);
 }
 function draw(frame,next,blend=0,events=[]){
  resize();if(!canvas.width)return;
  const tick=frame.tick+blend;ctx.globalAlpha=1;ctx.clearRect(0,0,canvas.width,canvas.height);ground(frame.map,tick);
  const z=frame.arena.safeZone,m=z.min;
  if(m){ctx.fillStyle='#e14e6230';ctx.fillRect(0,0,26*u,m*u);ctx.fillRect(0,(26-m)*u,26*u,m*u);ctx.fillRect(0,m*u,m*u,(26-2*m)*u);ctx.fillRect((26-m)*u,m*u,m*u,(26-2*m)*u);
   ctx.strokeStyle='#f88080';ctx.lineWidth=2;ctx.strokeRect(m*u+1,m*u+1,(26-2*m)*u-2,(26-2*m)*u-2);}
  if(z.nextShrinkTick!==null&&z.nextShrinkTick-frame.tick<=30){ctx.strokeStyle='#ffbc8b99';ctx.lineWidth=1.5;ctx.setLineDash([6,6]);ctx.strokeRect(z.nextMin*u,z.nextMin*u,(26-z.nextMin*2)*u,(26-z.nextMin*2)*u);ctx.setLineDash([]);}
  const box=frame.arena.supply;
  if(box){const x=(box.x+1)*u,y=(box.y+1)*u,color=box.type==='rapid'?'#f2c45e':'#61e4ce';
   ctx.strokeStyle=color;ctx.globalAlpha=.6;ctx.lineWidth=1.5;ctx.setLineDash(box.available?[]:[4,4]);ctx.beginPath();ctx.arc(x,y,u*(1.25+Math.sin(tick*.3)*.06),0,2*Math.PI);ctx.stroke();ctx.setLineDash([]);ctx.globalAlpha=1;
   rect(x-u*.5,y-u*.5,u,u,u*.1,'#17272f');ctx.fillStyle=color;ctx.textAlign='center';ctx.font=`bold ${u*.95}px Consolas`;ctx.fillText(box.available?(box.type==='rapid'?'»':'+'):String(Math.max(1,Math.ceil((box.appearTick-frame.tick)/10))),x,y+u*.32);
  }
  for(const id of ['A','B','C','D'])tank(id,frame.tanks[id],next?.tanks[id],blend,tick);
  for(const b of frame.bullets){const dx=[0,1,0,-1][b.dir],dy=[-1,0,1,0][b.dir],x=(b.x+.5)*u,y=(b.y+.5)*u;
   ctx.strokeStyle=COLORS[b.owner]+'88';ctx.lineWidth=u*.14;ctx.beginPath();ctx.moveTo(x-dx*u*.6,y-dy*u*.6);ctx.lineTo(x,y);ctx.stroke();circle(x,y,u*.18,COLORS[b.owner]);circle(x,y,u*.09,'#fff5dc');}
  grass(frame.map);
  if(frame.arena.radarPulse){ctx.fillStyle='#60e3d60c';ctx.fillRect(0,0,26*u,26*u);ctx.strokeStyle='#60e3d677';ctx.lineWidth=2;ctx.beginPath();ctx.moveTo(0,(tick%20)/20*26*u);ctx.lineTo(26*u,(tick%20)/20*26*u);ctx.stroke();}
  for(const e of events){const age=(tick-e.tick)/6;if(age<0||age>1||!['death','armorHit','repair','rapid'].includes(e.kind))continue;
   const x=(e.x+.7)*u,y=(e.y+.7)*u;ctx.globalAlpha=1-age;ctx.strokeStyle=e.kind==='repair'?'#74f5c7':e.kind==='death'?'#ffbc70':'#e5f8ff';ctx.lineWidth=(1-age)*u*.14;ctx.beginPath();ctx.arc(x,y,u*(.3+age*(e.kind==='death'?2:1)),0,2*Math.PI);ctx.stroke();
   if(e.kind==='death')for(let k=0;k<8;k++){const a=k*Math.PI/4;circle(x+Math.cos(a)*age*u*2,y+Math.sin(a)*age*u*2,u*.12,'#ffbe75');}ctx.globalAlpha=1;
  }
 }
 return {draw};
}
