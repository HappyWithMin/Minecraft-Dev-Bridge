import test from 'node:test';
import assert from 'node:assert/strict';
import { definitions, scenarioSummary, shapeStatus, validate } from '../scripts/tools.mjs';

const status = {
  ok: true, connected: true, player: { x: 1 }, screen: null,
  slots: [{ slot: 0, item: 'minecraft:air', count: 0 }, { slot: 1, item: 'minecraft:bow', count: 1 }, { slot: 2, item: 'minecraft:air', count: 0 }],
};

test('mc_status can drop empty slots and keep only requested fields', () => {
  assert.deepEqual(shapeStatus(status, { compact: true }).slots, [{ slot: 1, item: 'minecraft:bow', count: 1 }]);
  assert.deepEqual(shapeStatus(status, { fields: ['connected', 'player'] }), { ok: true, connected: true, player: { x: 1 } });
  assert.equal(shapeStatus(status, {}), status, 'default output is unchanged');
  const schema = definitions.find((t) => t.name === 'mc_status').inputSchema;
  validate({ fields: ['player'], compact: true }, schema);
  assert.throws(() => validate({ compact: 'yes' }, schema), /boolean/);
});

test('scenario summary keeps step count, asserts, paths and the failing input but not bulky results', () => {
  const big = { slots: Array.from({ length: 46 }, (_, slot) => ({ slot, item: 'minecraft:air' })) };
  const report = {
    name: 'demo', passed: false, error: 'Assertion failed: hidden', failedStep: 3, reportPath: 'C:/r.json',
    startedAt: 's', finishedAt: 'f',
    steps: [
      { step: { tool: 'mc_status' }, result: big, elapsedMs: 5 },
      { step: { tool: 'mc_screenshot' }, result: { path: 'C:/a.png', width: 1920 }, elapsedMs: 700 },
      { step: { waitMs: 100 }, result: { waitedMs: 100 }, elapsedMs: 101 },
    ],
    captures: [{ id: 'x', state: 'finished', savedFrames: 20, frames: Array(20).fill({ t: 1 }), manifestPath: 'm', viewerPath: 'v' }],
  };
  const inputs = [{ tool: 'mc_status' }, { tool: 'mc_screenshot' }, { waitMs: 100 }, { assert: { path: 'hidden', equals: false } }];
  const summary = scenarioSummary(report, inputs);
  assert.equal(summary.steps.length, 3);
  assert.deepEqual(summary.steps[1], { tool: 'mc_screenshot', elapsedMs: 700, path: 'C:/a.png' });
  assert.deepEqual(summary.failedStepInput, { assert: { path: 'hidden', equals: false } });
  assert.equal(summary.captures[0].frames, undefined);
  assert.ok(JSON.stringify(summary).length < JSON.stringify(report).length / 3);
});
