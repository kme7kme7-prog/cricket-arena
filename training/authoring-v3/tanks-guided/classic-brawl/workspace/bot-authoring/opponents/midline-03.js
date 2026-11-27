// provenance: reference/tank-workspace-v2.6/entries/baseline-03/bot.js
var S={tick:-1,seen:{},target:'',trail:[],shot:null};
var DX=[0,1,0,-1],DY=[-1,0,1,0],MV=['up','right','down','left','stay'];
function cover(p,x,y){return x>=p.x&&x<p.x+2&&y>=p.y&&y<p.y+2;}
function overlap(a,b){return a.x<b.x+2&&a.x+2>b.x&&a.y<b.y+2&&a.y+2>b.y;}
function free(m,x,y){if(x<0||y<0||x>24||y>24)return false;for(var j=0;j<2;j++)for(var i=0;i<2;i++){var c=m[y+j][x+i];if(c!==0&&c!==4)return false;}return true;}
function muzzle(p,d){return {x:p.x+(d===1?2:d===3?-1:0),y:p.y+(d===2?2:d===0?-1:0),dir:d};}
function beam(m,b,p,n){var d=b.dir;if(d===0||d===2){if(b.x<p.x||b.x>=p.x+2)return false;if(d===0&&(p.y>b.y||p.y+1<b.y-n))return false;if(d===2&&(p.y+1<b.y||p.y>b.y+n))return false;}else{if(b.y<p.y||b.y>=p.y+2)return false;if(d===3&&(p.x>b.x||p.x+1<b.x-n))return false;if(d===1&&(p.x+1<b.x||p.x>b.x+n))return false;}var x=b.x,y=b.y;for(var k=0;k<=n;k++,x+=DX[d],y+=DY[d]){if(x<0||y<0||x>25||y>25)return false;if(m[y][x]===1||m[y][x]===2)return false;if(cover(p,x,y))return true;}return false;}
function distance(a,b){return Math.abs(a.x-b.x)+Math.abs(a.y-b.y);}
function attack(m,p,d,e){var b=muzzle(p,d),range=distance(p,e);if(range>16)return 0;var travel=Math.max(0,Math.ceil((range-2)/3)-1),pred={x:e.x+e.vx*Math.min(travel,2),y:e.y+e.vy*Math.min(travel,2)};if(!free(m,pred.x,pred.y))pred=e;var value=beam(m,b,e,20)?0.65:0;if(beam(m,b,pred,20))value+=0.7;if(e.invincibleTicks>travel+1)value*=0.12;if(e.hurtTicks>travel+1)value*=0.3;return value/(1+range*0.035);}
function decide(state){
 try{
 var t=state.tick,p=state.self,m=state.map,es=state.radar.tanks,bs=state.radar.bullets,z=state.arena.safeZone;
 var reset=t<=S.tick||t-S.tick>1;if(reset){S.trail=[];S.target='';S.shot=null;}
 var oldShot=S.shot,own=[];
 if(oldShot&&t-oldShot.tick<=2&&p.fireCooldown>0){var n=t-oldShot.tick;own.push({x:oldShot.x+DX[oldShot.dir]*3*n,y:oldShot.y+DY[oldShot.dir]*3*n,dir:oldShot.dir});}
 for(var e of es){var prev=S.seen[e.id],dt=prev?t-prev.tick:99;e.vx=dt===1?Math.max(-1,Math.min(1,e.x-prev.x)):0;e.vy=dt===1?Math.max(-1,Math.min(1,e.y-prev.y)):0;S.seen[e.id]={x:e.x,y:e.y,tick:t,dir:e.dir,hp:e.hp};}
 for(var o of state.opponents)if(o.lives===0||o.respawnTicks>0)delete S.seen[o.id];
 var me=state.scoreboard.find(function(a){return a.id===p.id;}),bestOther=Math.max.apply(null,state.opponents.filter(function(a){return a.lives>0;}).map(function(a){return a.points;}));
 var leading=me.points>bestOther,late=t>450,conserve=late&&leading&&p.lives===1;
 var urgent=late&&!leading,active=state.opponents.filter(function(a){return a.lives>0;}).length;
 var target=null,ts=-1e9;for(var e of es){var score=14-distance(p,e)+(e.hp===1?5:0)+(e.id===S.target?3:0)-(e.invincibleTicks>3?8:0);if(urgent){var sc=state.opponents.find(function(o){return o.id===e.id;});score+=sc&&sc.points===bestOther?3:0;}if(score>ts){ts=score;target=e;}}if(target)S.target=target.id;
 var dist=new Int16Array(625),first=new Int8Array(625),q=new Int16Array(625);dist.fill(-1);first.fill(4);var start=p.y*25+p.x,head=0,tail=0;q[tail++]=start;dist[start]=0;
 while(head<tail){var id=q[head++],x=id%25,y=(id/25)|0;for(var d=0;d<4;d++){var nx=x+DX[d],ny=y+DY[d],nid=ny*25+nx;if(!free(m,nx,ny)||dist[nid]>=0||es.some(function(e){return overlap({x:nx,y:ny},e);}))continue;dist[nid]=dist[id]+1;first[nid]=id===start?d:first[id];q[tail++]=nid;}}
 var need=z.nextShrinkTick!==null&&z.nextShrinkTick-t<35?z.nextMin:z.min;
 function zoneCost(a){return Math.max(0,need-a.x)+Math.max(0,need-a.y)+Math.max(0,a.x+1-(25-need))+Math.max(0,a.y+1-(25-need));}
 function risk(a,shoot){if(p.invincibleTicks>0&&!shoot)return 0;var r=0;for(var b of bs){var immune=own.some(function(v){return v.x===b.x&&v.y===b.y&&v.dir===b.dir;});if(!immune&&beam(m,b,a,3))r+=p.hurtTicks>1?4:90;if(!immune&&beam(m,b,a,6))r+=8;}for(var e of es){var b=muzzle(e,e.dir);if(beam(m,b,a,3))r+=22;if(beam(m,b,a,9))r+=6;}return r;}
 var goal=start,gscore=-1e9;
 var supply=state.arena.supply;
 for(var qi=0;qi<tail;qi++){var id=q[qi],a={x:id%25,y:(id/25)|0},travel=dist[id];var score=-travel*0.65-zoneCost(a)*15;
 if(target){var aa=0;for(var d=0;d<4;d++)aa=Math.max(aa,attack(m,a,d,target));score+=aa*(target.hp===1?18:13);score-=distance(a,target)*(urgent?0.7:0.25);if(overlap(a,target))score-=30;}
 else {var history=null;for(var key in S.seen){var h=S.seen[key];if(t-h.tick<35&&(!history||h.tick>history.tick))history=h;}if(history)score-=distance(a,history)*0.6;else{var sweep=[{x:10,y:10},{x:14,y:10},{x:14,y:14},{x:10,y:14}][((t/22)|0)%4];score-=distance(a,sweep)*0.6;}}
 if(supply&&t<supply.expireTick&&(supply.type==='rapid'||p.hp<2)){var sd=distance(a,supply);score+=Math.max(0,11-sd)*(supply.type==='repair'?1.5:0.7);}
 score-=risk(a,false)*0.13;
 if(conserve&&target)score+=Math.min(8,distance(a,target))*0.8;
 if(score>gscore){gscore=score;goal=id;}}
 var planned=first[goal],best=-1e9,chosen=4,fire=false;
 var shotValue=0;for(var e of es)shotValue=Math.max(shotValue,attack(m,p,p.dir,e)*(e.hp===1?1.5:1));
 for(var d=0;d<5;d++){var a={x:p.x+(d<4?DX[d]:0),y:p.y+(d<4?DY[d]:0)},blocked=d<4&&(!free(m,a.x,a.y)||es.some(function(e){return overlap(a,e);}));if(blocked)a={x:p.x,y:p.y};var nd=d<4?d:p.dir;
 var shoot=p.fireCooldown===0&&shotValue>0.45;
 var rr=risk(a,shoot);if(p.invincibleTicks>0&&shoot&&rr>15&&shotValue<1.5)shoot=false;
 var score=-rr*(p.hp===1?1.8:1)-zoneCost(a)*30+(d===planned?5:0)+(shoot?shotValue*12:0)-(blocked?3:0);
 if(target){score+=attack(m,a,nd,target)*5;score-=distance(a,target)*(urgent?0.28:0.08);}
 var visits=0;for(var v of S.trail)if(v.x===a.x&&v.y===a.y)visits++;score-=visits*0.35;if(d===4&&p.fireCooldown>0)score-=0.8;
 if(score>best){best=score;chosen=d;fire=shoot;}}
 // A blocked turn can prepare purposeful brick clearance without changing position.
 if(!target&&p.fireCooldown===0){var b=muzzle(p,p.dir);if(b.x>=0&&b.y>=0&&b.x<26&&b.y<26&&m[b.y][b.x]===1)fire=true;}
 if(fire){var b=muzzle(p,p.dir);S.shot={x:b.x,y:b.y,dir:b.dir,tick:t};}
 S.tick=t;S.trail.push({x:p.x,y:p.y});if(S.trail.length>12)S.trail.shift();
 return {move:MV[chosen],fire:!!fire,intent:zoneCost(p)>0?'retreat':supply&&distance(p,supply)<5?'resupply':target?(conserve?'retreat':'pursue'):'advance'};
 }catch(e){return {move:'stay',fire:false,intent:'hold'};}
}
