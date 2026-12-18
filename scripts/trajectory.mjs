/** Self-contained, offline trajectory inspector. Embed numbers and validated game actions only. */
export function trajectoryViewer(report) {
  const trace=report.trace.map(({step,keys,x,y,z,vx,vy,vz,yaw,pitch,ground,sprint,collision})=>
    [x,y,z,vx,vy,vz,yaw,pitch,step,ground,sprint,collision,keys]);
  const data=JSON.stringify({trace,pass:report.passed,events:report.events.map(e=>[e.tick,e.event]),
    targets:(report.plan.targets??[]).map(t=>[t.x,t.y,t.z,t.radius??.35])}).replaceAll('<','\\u003c');
  return String.raw`<!doctype html><html lang="zh-CN"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<title>逐刻移动回放</title>
<style>
*{box-sizing:border-box}body{margin:auto;max-width:940px;padding:18px;font:16px/1.55 system-ui,sans-serif;background:#0b1520;color:#edf4f7}
h1{font-size:23px;margin:0}header,nav{display:flex;gap:9px;align-items:center;flex-wrap:wrap}header{justify-content:space-between}
p{margin:6px 0;color:#b5c5d7}strong{color:#74e2d4}svg{width:100%;display:block;background:#111f30;border-radius:12px}
label,small{font-size:14px;color:#c0d2e5}section{margin:12px 0}input{flex:1;min-width:100px;accent-color:#62dbca}
button{background:#233953;border:1px solid #3a5572;border-radius:8px;padding:9px 13px;font:inherit;color:inherit;cursor:pointer}
output{font-variant-numeric:tabular-nums}#detail{display:block;white-space:pre-wrap;padding:10px;background:#182940;border-radius:10px}
#events{display:flex;flex-wrap:wrap;gap:6px;margin-top:12px}#events button{font-size:13px;padding:5px 10px}
</style>
<header><h1>逐刻移动回放</h1><strong id="state"></strong></header>
<p>客户端实测　<span style="color:#70dfd0">● 着地</span>　<span style="color:#ffc16a">● 腾空</span>　◯ 目标半径</p>
<section><label>俯视图　右为 +X，下为 +Z</label><svg id="map" viewBox="0 0 650 310"></svg></section>
<section><label>脚底高度 Y　横轴为游戏刻</label><svg id="profile" viewBox="0 0 650 115"></svg></section>
<nav><button id="prev">上刻</button><input id="slider" aria-label="选择游戏刻" type="range" min="0" value="0"><button id="next">下刻</button></nav>
<output id="detail"></output><div id="events"></div>
<p><small>滑动或点选事件查看当刻输入与结果。速度为本地玩家的下一刻初速度，单位为格每刻。序号从 0 开始。</small></p>
<script>
const data=${data}, rows=data.trace, by=id=>document.getElementById(id),range=by('slider');
function node(svg,tag,attrs,text){
  const n=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(const [key,value] of Object.entries(attrs))n.setAttribute(key,value);
  if(text!=null)n.textContent=text;
  svg.appendChild(n);return n;
}
const all=rows.concat(data.targets),bounds=i=>[Math.min(...all.map(r=>r[i])),Math.max(...all.map(r=>r[i]))],
[x0,x1]=bounds(0),[y0,y1]=bounds(1),[z0,z1]=bounds(2),scale=Math.min(570/(x1-x0+1.6),254/(z1-z0+1.6)),
x=r=>325+(r[0]-(x1+x0)/2)*scale,z=r=>155+(r[2]-(z1+z0)/2)*scale,
u=i=>56+i*565/Math.max(1,rows.length-1),h=r=>90-70*(r[1]-y0)/Math.max(.01,y1-y0);
const map=by('map'),profile=by('profile');
for(let i=Math.floor(x0)-1;i<=x1+1&&x1-x0<60;i++)node(map,'line',{x1:x([i]),x2:x([i]),y1:0,y2:310,stroke:'#21354a'});
for(let i=Math.floor(z0)-1;i<=z1+1&&z1-z0<60;i++)node(map,'line',{y1:z([0,0,i]),y2:z([0,0,i]),x1:0,x2:650,stroke:'#21354a'});
data.targets.forEach((t,i)=>{
  node(map,'circle',{cx:x(t),cy:z(t),r:t[3]*scale,fill:'#294969',stroke:'#95b9e6'});
  node(map,'text',{x:x(t)+12,y:z(t)-10,fill:'#ffffff','font-size':16},i);
});
for(const y of new Set([y0,y1]))node(profile,'text',{x:4,y:h([0,y])+5,fill:'#c0d2e5','font-size':13},y.toFixed(2));
for(const [svg,X,Y] of [[map,x,z],[profile,(_,i)=>u(i),h]]) {
  node(svg,'polyline',{points:rows.map((r,i)=>X(r,i)+','+Y(r)).join(' '),fill:'none',stroke:'#81b3cf','stroke-width':2});
  rows.forEach((r,i)=>node(svg,'circle',{cx:X(r,i),cy:Y(r),r:3,fill:r[9]?'#70dfd0':'#ffc16a'}).onclick=()=>show(i));
}
const focus=node(map,'circle',{r:7,stroke:'white','stroke-width':3,fill:'#136cb2'}),bar=node(profile,'line',{y1:4,y2:107,stroke:'white','stroke-width':2});
range.max=rows.length-1;by('state').textContent=(data.pass?'完成':'中止')+' · '+range.max+' 刻';
function show(n){
  range.value=n;const i=+range.value,r=rows[i];
  focus.setAttribute('cx',x(r));focus.setAttribute('cy',z(r));bar.setAttribute('x1',u(i));bar.setAttribute('x2',u(i));
  const fmt=(a,b)=>r.slice(a,b).map(v=>v.toFixed(3)).join('  ');
  by('detail').textContent='刻 '+i+'　步骤 '+r[8]+'　'+(r[9]?'着地':'空中')+(r[10]?'　疾跑':'')+(r[11]?'　碰撞':'')+
    '\n按键　'+(r[12].join(' + ')||'无')+'\n位置　'+fmt(0,3)+'\n速度　'+fmt(3,6)+'\n朝向　'+fmt(6,8);
}
range.oninput=()=>show(range.value);by('prev').onclick=()=>show(+range.value-1);by('next').onclick=()=>show(+range.value+1);
for(const [i,name] of data.events){
  const b=document.createElement('button');b.textContent=i+' · '+({landed:'落地',airborne:'腾空',reached:'站稳'}[name]||name);
  b.onclick=()=>show(i);by('events').appendChild(b);
}
show(0);
</script></html>`;
}
