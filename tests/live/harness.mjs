// Shared helpers for the live suite. The configuration comes from MCBRIDGE_CONFIG (set by run.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { execute } from '../../scripts/tools.mjs';
import { config } from '../../scripts/paths.mjs';

export const c=config();
export const NAME=c.username;
const serverLog=path.join(c.serverDir,'logs','latest.log');
export const clientLog=player=>path.join(player?path.join(c.runtimeDir,'players',player):c.runtimeDir,'client','logs','latest.log');
export const t=(name,args={})=>execute(name,args);
export const sleep=ms=>new Promise(r=>setTimeout(r,ms));
export const cmd=async command=>(await t('mc_server_command',{command})).output;
export const status=(extra={})=>t('mc_status',extra);
/** Byte offset in the server log; events() returns the probe's EVT lines written after it. */
export const mark=()=>fs.statSync(serverLog).size;
export function events(from) {
  return fs.readFileSync(serverLog).subarray(from).toString('utf8').split(/\r?\n/).filter(l=>l.includes('EVT ')).map(l=>l.slice(l.indexOf('EVT ')+4));
}

export const results={passed:0,failed:[]};
export function check(name,ok,detail='') {
  if(ok)results.passed++;else results.failed.push(name);
  console.log(`${ok?'PASS':'FAIL'}  ${name}${detail?'  -> '+String(detail).slice(0,500):''}`);
}
export async function attempt(name,fn) {
  try {await fn();}catch(e) {results.failed.push(name);console.log(`FAIL  ${name}  -> threw: ${e.message}`);}
}

/** Stand the player on a clean spot of the flat world, facing south (+z), in survival with an empty inventory. */
export async function arena(player=NAME) {
  const p=player===NAME?{}:{player};
  await t('mc_stop',p);
  try {await t('mc_interact',{...p,action:'force_close_screen'});}catch {}
  await cmd(`gamemode survival ${player}`);
  await cmd(`clear ${player}`);
  await cmd('fill -3 -60 -3 3 -56 5 air');
  await cmd('kill @e[type=item]');
  await cmd(`tp ${player} 0.5 -60 0.5 0 0`);
  await sleep(400);
  await t('mc_look',{...p,yaw:0,pitch:0});
  await t('mc_hotbar',{...p,slot:0});
  await sleep(150);
}

/** Starts a player's client if needed and waits until it is in the world with no screen open. */
export async function ready(player) {
  const p=player?{player}:{};
  await t('mc_launch',p);
  for(let i=0;i<120;i++) {
    try {const s=await t('mc_status',p);if(s.connected&&!s.screen&&!s.loading)return s;}catch {}
    await sleep(1000);
  }
  throw Error(`${player??NAME} did not get into the world within 2 minutes; check mc_logs`);
}
