// Run: node ai.test.js   (from the project/repo root; no dependencies)
'use strict';
const assert = require('node:assert');
const AI = require('./ai.js');

// Seeded RNG is deterministic and in range
const r1 = AI.makeRng('echo-2027'), r2 = AI.makeRng('echo-2027');
for (let i = 0; i < 50; i++) {
  const a = r1(), b = r2();
  assert.strictEqual(a, b, 'same seed must reproduce');
  assert.ok(a >= 0 && a < 1);
}
assert.notStrictEqual(AI.makeRng('a')(), AI.makeRng('b')());

// Direction quantization (screen space: +y is south)
assert.strictEqual(AI.quantizeDirection(1, 0), 0);   // east
assert.strictEqual(AI.quantizeDirection(0, 1), 2);   // south
assert.strictEqual(AI.quantizeDirection(-1, 0), 4);  // west
assert.strictEqual(AI.quantizeDirection(0, -1), 6);  // north
assert.strictEqual(AI.quantizeDirection(0, 0), -1);  // idle

// Model learns a repeated habit: east -> south, over and over
const w = new AI.WardenModel();
for (let i = 0; i < 40; i++) {
  w.observe(200, 0, 480, 300, 960, 600, false);  // east
  w.observe(0, 200, 480, 300, 960, 600, false);  // south
}
const dist = w.distribution(); // lastDir is south; south->east was seen repeatedly
assert.ok(dist[0] > dist[4], 'learned transition should beat the opposite direction');
assert.ok(w.favoriteDirection(), 'a favourite direction should emerge');
const pred = w.predict(480, 300, 0, 200, 265, 0.8, 960, 600);
assert.ok(pred.x >= 30 && pred.x <= 930 && pred.y >= 30 && pred.y <= 570, 'prediction inside arena');
assert.ok(pred.confidence > 0.15 && pred.confidence <= 1, 'confidence sane: ' + pred.confidence);

// A fresh model is honestly uncertain
const fresh = new AI.WardenModel();
const p0 = fresh.predict(480, 300, 0, 0, 265, 0.8, 960, 600);
assert.ok(p0.confidence < pred.confidence, 'confidence grows with data');

// Arena generation: deterministic, obstacles clear of spawn, count scales
const a1 = AI.generateArena('echo-2027', 1, 960, 600);
const a2 = AI.generateArena('echo-2027', 1, 960, 600);
assert.deepStrictEqual(a1.obstacles, a2.obstacles);
assert.ok(a1.obstacles.length >= 5);
for (const o of a1.obstacles) {
  const cx = o.x + o.w / 2, cy = o.y + o.h / 2;
  assert.ok(Math.hypot(cx - 480, cy - 300) >= 150, 'spawn area stays clear');
}
assert.ok(AI.generateArena('echo-2027', 3, 960, 600).obstacles.length >= a1.obstacles.length);

// Dialogue lines exist for every event the game emits
for (const ev of ['start', 'learning', 'hit', 'miss', 'core', 'level', 'win', 'lose']) {
  assert.ok(typeof w.line(ev, () => 0) === 'string' && w.line(ev, () => 0).length > 3, ev);
}

// Idle samples must not teach zone preference or direction habits
const idle = new AI.WardenModel();
for (let i = 0; i < 50; i++) idle.observe(0, 0, 100, 100, 960, 600, false);
assert.strictEqual(idle.samples, 0, 'idle time teaches no transitions');
assert.ok(idle.zoneVisits.every((v) => v === 0), 'idle time teaches no zone bias');
assert.strictEqual(idle.favoriteDirection(), null);

console.log('All Echo Warden AI tests passed.');
