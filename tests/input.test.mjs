import test from 'node:test';
import assert from 'node:assert/strict';
import {gameKey, physicalKey, prepareInput} from '../scripts/input.mjs';
import {definitions,validate,execute} from '../scripts/tools.mjs';

const parse=(name,args)=>{
  validate(args,definitions.find(t=>t.name===name).inputSchema);
  return prepareInput(name,args);
};

test('physical keys cover both sides, SDL, Minecraft and common names',()=>{
  for(const name of ['right_shift','RShift','RIGHT SHIFT','rightShift','ShiftRight','key.keyboard.right.shift','SDL_SCANCODE_RSHIFT','scan:229'])
    assert.equal(physicalKey(name),229,name);
  assert.deepEqual(['LCtrl','Shift','Alt','LSuper','right_control','right.shift','right-alt','RGUI'].map(physicalKey),[224,225,226,227,228,229,230,231]);
  assert.deepEqual(['KeyE','W','Digit2','Escape','ArrowRight','ArrowLeft','F1','F12','F24','numpad0','key.keyboard.keypad.enter','PageDown'].map(physicalKey),[8,26,31,41,79,80,58,69,115,98,88,78]);
  assert.equal(physicalKey('bind:key.inventory'),'bind:key.inventory');
  assert.equal(physicalKey('key.keyboard.1'),30);
  assert.equal(physicalKey('key.keyboard.0'),39);
  assert.equal(physicalKey('key.keyboard.229'),229);
  assert.equal(gameKey('left'),'left');
  assert.equal(physicalKey('left'),80);
  assert.deepEqual(parse('mc_input',{keys:['jump','right_shift','w'],durationMs:10}).keys,['jump',229,26]);
  for(const bad of ['unknown','scan:512','scan:0','scan:-1','F25','bind:',' '])assert.throws(()=>physicalKey(bad));
});

test('chords, mouse and text are normalized and strictly bounded',()=>{
  assert.deepEqual(parse('mc_key',{key:'right_ctrl+Shift+P',action:'down'}).keys,[228,225,19]);
  assert.equal(parse('mc_key',{key:'K',action:'down'}).durationMs,10000);
  assert.equal(parse('mc_mouse',{action:'click',button:'middle'}).button,2);
  assert.equal(parse('mc_mouse',{action:'click',button:'right'}).button,3);
  assert.equal(parse('mc_mouse',{action:'down'}).durationMs,10000);
  assert.equal(parse('mc_text',{text:'测🌿'}).action,'type');
  assert.equal(parse('mc_text',{text:'测🌿',action:'preedit',caret:2}).caret,2);
  for(const [name,args] of [
    ['mc_key',{key:'Shift+LShift'}],['mc_input',{keys:['w','W'],durationMs:1}],
    ['mc_key',{key:'a+',action:'tap'}],['mc_key',{key:'a',action:'up',durationMs:2}],
    ['mc_key',{key:'a',action:'down',durationMs:10001}],['mc_key',{key:'a',scancode:5}],
    ['mc_mouse',{action:'move',x:1}],['mc_mouse',{action:'move',x:1,y:1,dy:2}],
    ['mc_mouse',{action:'click',x:2,y:0,space:'normalized'}],['mc_mouse',{action:'click',button:'33'}],['mc_mouse',{action:'click',button:'0x1'}],
    ['mc_mouse',{action:'scroll',dx:0}],['mc_mouse',{action:'move',dx:Infinity}],
    ['mc_text',{text:'🐟',action:'preedit',caret:2}],['mc_text',{text:'bad\0'}],
    ['mc_text',{text:'\ud800'}],['mc_text',{text:'x'.repeat(4097)}],['mc_text',{text:'x',op:'quit'}]
  ])assert.throws(()=>parse(name,args),JSON.stringify(args));
});

test('invalid late steps reject the entire scenario before any RPC',async()=>{
  for(const [tool,args,message] of [
    ['mc_key',{key:'right_shift+bad-key'},/Unknown key/],
    ['mc_mouse',{action:'move',dx:1,x:1},/together/],
    ['mc_text',{text:'x',caret:2},/caret/]
  ])await assert.rejects(execute('mc_run_scenario',{name:'preflight',steps:[
    {tool:'mc_key',args:{key:'right_shift'}},{tool:'mc_mouse',args:{action:'click'}},
    {tool:'mc_text',args:{text:'测试'}},{tool,args}
  ]},{}),message);
});
