import test from 'node:test';
import assert from 'node:assert/strict';
import {checkVersions} from '../scripts/versions.mjs';

const absent={minecraftRoot:'not-an-installed-game',version:'obsolete'};
test('reports the latest release and build independently of the migration target and the local installation', async () => {
  const read=async url=>{
    if (url.includes('mojang.com')) return {latest:{release:'26.5'}};
    if (url.includes('papermc.io')) return [{id:50,channel:'STABLE',downloads:{'server:default':{url:'a'}}},{id:58,channel:'ALPHA',downloads:{'server:default':{url:'b'}}}];
    return [{loader:{version:'0.21.0',stable:false}},{loader:{version:'0.20.1',stable:true}}];
  };
  const report=await checkVersions('26.4',absent,read);
  assert.equal(report.minecraft.newerReleaseAvailable,true);
  assert.equal(report.target,'26.4');
  assert.equal(report.paper.latestBuild,58);
  assert.equal(report.paper.latestStable,50);
  assert.equal(report.fabric.latestStableLoader,'0.20.1');
  assert.ok(report.bridge.error);
});

test('a source outage remains unknown without discarding independent results',async ()=>{
  const read=async url=>{
    if (url.includes('mojang.com')) return {latest:{release:'26.4'}};
    throw Error('offline');
  };
  const report=await checkVersions('26.4',absent,read);
  assert.equal(report.minecraft.latestRelease,'26.4');
  assert.equal(report.paper.error,'offline');
  assert.equal(report.paper.updateAvailable,null);
  assert.equal(report.fabric.latestStableLoader,undefined);
});

test('legacy standalone profiles stay pinned while automatic project bindings follow the target',async()=>{
  const {pinnedProfile}=await import('../scripts/versions.mjs');
  const config={version:'Known 26.3'};
  assert.equal(pinnedProfile(config),config.version);
  assert.equal(pinnedProfile({...config,profilePinned:false}),undefined);
  assert.equal(pinnedProfile({...config,projectRoot:'project'}),undefined);
  assert.equal(pinnedProfile({...config,projectRoot:'project',profilePinned:true}),config.version);
});
