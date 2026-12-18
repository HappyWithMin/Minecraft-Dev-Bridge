import {test} from 'node:test';
import assert from 'node:assert/strict';
import {trajectoryViewer} from '../scripts/trajectory.mjs';
import vm from 'node:vm';

test('offline inspector supports tick jumps, degenerate positions and untrusted script text',()=>{
  const sample={keys:[],x:2,y:10,z:-5,vx:0,vy:0,vz:0,yaw:170,pitch:10,step:0,ground:true};
  const html=trajectoryViewer({passed:true,events:[{tick:1,event:'airborne'}],plan:{},
    trace:[sample,{...sample,ground:false,keys:['</script>'],y:10.4}]});
  assert.equal(html.match(/<\/script>/g).length,1);
  const el=()=>({children:[],setAttribute(k,v){this[k]=v;},appendChild(e){this.children.push(e);}});
  const ids={};
  const document={getElementById:k=>ids[k]??=el(),createElementNS:el,createElement:el};
  vm.runInNewContext(html.split('<script>')[1].split('</script>')[0],{document},{timeout:1000});
  assert.match(ids.detail.textContent,/着地/);
  ids.events.children[0].onclick();
  assert.match(ids.detail.textContent,/空中/);
  assert.ok(ids.map.children.every(n=>![n.cx,n.cy].some(v=>Number.isNaN(v))));
});
