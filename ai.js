/*
 * Echo Warden — adaptive opponent model.
 *
 * The Warden is a small, fully local, deterministic model (no network, no API):
 *  1. A first-order Markov chain over 8 movement directions learns which
 *     direction the player tends to choose next, given their current direction.
 *  2. Velocity extrapolation and a coarse zone-preference histogram are blended
 *     in, so the prediction is "where you are likely to be in ~0.8 seconds".
 *  3. Prediction confidence is the probability mass of the most likely next
 *     direction; it rises as the model sees repeated habits and falls when the
 *     player deliberately varies their movement. That confidence drives trap
 *     size/speed and the Warden's dialogue, so the player can *see* the AI learn.
 *
 * The same seeded RNG also generates each arena layout, so a seed string
 * reproduces the same level for judges and for demo recording.
 */
(function (global) {
  'use strict';

  var DIRS = [
    { name: 'east', x: 1, y: 0 }, { name: 'south-east', x: 1, y: 1 },
    { name: 'south', x: 0, y: 1 }, { name: 'south-west', x: -1, y: 1 },
    { name: 'west', x: -1, y: 0 }, { name: 'north-west', x: -1, y: -1 },
    { name: 'north', x: 0, y: -1 }, { name: 'north-east', x: 1, y: -1 }
  ];

  function hashSeed(str) {
    var h = 2166136261;
    str = String(str || 'echo');
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return h >>> 0;
  }

  // mulberry32: tiny deterministic PRNG, good enough for level generation.
  function makeRng(seedStr) {
    var a = hashSeed(seedStr);
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function quantizeDirection(vx, vy) {
    if (Math.abs(vx) < 0.15 && Math.abs(vy) < 0.15) return -1; // idle
    var angle = Math.atan2(vy, vx); // -PI..PI, 0 = east, clockwise in screen space
    var idx = Math.round(angle / (Math.PI / 4));
    return ((idx % 8) + 8) % 8;
  }

  function WardenModel() {
    this.transitions = []; // [from][to] counts, Laplace-smoothed at read time
    for (var i = 0; i < 8; i++) this.transitions.push([0, 0, 0, 0, 0, 0, 0, 0]);
    this.zoneVisits = [0, 0, 0, 0, 0, 0, 0, 0, 0]; // 3x3 arena zones
    this.lastDir = -1;
    this.samples = 0;
    this.dashCount = 0;
    this.moveSamples = 0;
  }

  WardenModel.prototype.observe = function (vx, vy, x, y, arenaW, arenaH, dashed) {
    var dir = quantizeDirection(vx, vy);
    if (dashed) this.dashCount++;
    if (dir >= 0) {
      this.moveSamples++;
      if (this.lastDir >= 0 && dir !== this.lastDir) {
        this.transitions[this.lastDir][dir]++;
        this.samples++;
      } else if (this.lastDir >= 0 && dir === this.lastDir) {
        // Continuing straight is also a habit worth learning, at half weight.
        this.transitions[this.lastDir][dir] += 0.5;
        this.samples += 0.5;
      }
      this.lastDir = dir;
    }
    // Only moving samples teach the zone preference; standing still in one
    // zone should not make the model think the player favours it.
    if (dir >= 0) {
      var zx = Math.min(2, Math.max(0, Math.floor((x / arenaW) * 3)));
      var zy = Math.min(2, Math.max(0, Math.floor((y / arenaH) * 3)));
      this.zoneVisits[zy * 3 + zx]++;
    }
  };

  WardenModel.prototype.distribution = function () {
    var row = this.lastDir >= 0 ? this.transitions[this.lastDir] : [0,0,0,0,0,0,0,0];
    var total = 0, i;
    for (i = 0; i < 8; i++) total += row[i] + 1; // Laplace smoothing
    var out = [];
    for (i = 0; i < 8; i++) out.push((row[i] + 1) / total);
    return out;
  };

  WardenModel.prototype.favoriteDirection = function () {
    var totals = [0,0,0,0,0,0,0,0], i, j;
    for (i = 0; i < 8; i++) for (j = 0; j < 8; j++) totals[j] += this.transitions[i][j];
    var best = -1, bestVal = 0;
    for (j = 0; j < 8; j++) if (totals[j] > bestVal) { bestVal = totals[j]; best = j; }
    return bestVal >= 2 ? DIRS[best].name : null;
  };

  /*
   * Predict where the player will be in `horizon` seconds.
   * Returns {x, y, confidence, dirName}. Confidence is scaled by how much
   * data the model has, so early traps are honestly uncertain.
   */
  WardenModel.prototype.predict = function (px, py, vx, vy, speed, horizon, arenaW, arenaH) {
    var dist = this.distribution();
    var best = 0;
    for (var i = 1; i < 8; i++) if (dist[i] > dist[best]) best = i;
    var dataFactor = Math.min(1, this.samples / 24);
    var confidence = dist[best] * (0.35 + 0.65 * dataFactor);

    // Expected movement vector from the full distribution (not just argmax),
    // blended with current velocity so the trap leads a moving player.
    var ex = 0, ey = 0;
    for (i = 0; i < 8; i++) {
      var len = Math.hypot(DIRS[i].x, DIRS[i].y);
      ex += dist[i] * (DIRS[i].x / len);
      ey += dist[i] * (DIRS[i].y / len);
    }
    var blend = 0.35 + 0.45 * dataFactor; // trust the model more as it learns
    var mx = vx * (1 - blend) + ex * speed * blend;
    var my = vy * (1 - blend) + ey * speed * blend;

    // Slight pull toward the player's most-visited zone centre.
    var zone = 0;
    for (i = 1; i < 9; i++) if (this.zoneVisits[i] > this.zoneVisits[zone]) zone = i;
    var zoneX = ((zone % 3) + 0.5) * (arenaW / 3);
    var zoneY = (Math.floor(zone / 3) + 0.5) * (arenaH / 3);

    var x = px + mx * horizon + (zoneX - px) * 0.06 * dataFactor;
    var y = py + my * horizon + (zoneY - py) * 0.06 * dataFactor;
    x = Math.max(30, Math.min(arenaW - 30, x));
    y = Math.max(30, Math.min(arenaH - 30, y));
    return { x: x, y: y, confidence: confidence, dirName: DIRS[best].name };
  };

  WardenModel.prototype.line = function (event, rng) {
    rng = rng || Math.random;
    var fav = this.favoriteDirection();
    var lines = {
      start: ['I have no data on you yet. Please, move.', 'A new runner. Let us see your habits.'],
      learning: fav ? [
        'You favour the ' + fav + '. Noted.',
        'Your turns are becoming… legible. Especially toward the ' + fav + '.'
      ] : ['Interesting. Keep moving; I am taking notes.'],
      hit: ['Predicted. Your habits betray you.', 'You ran exactly where the model said you would.'],
      miss: ['You changed pattern. Updating model…', 'A feint? Or panic? Either way: new data.'],
      core: ['Take the core. It will not save you from yourself.', 'Greed makes you predictable.'],
      level: ['Enough data. Now I hunt properly.', 'Model converged. Raising the pressure.'],
      win: ['You outran your own shadow. This time.', 'Impossible. Recalibrating… congratulations.'],
      lose: ['I did not beat you. Your habits did.', 'Run it back. Move like someone else.']
    };
    var pool = lines[event] || lines.learning;
    return pool[Math.floor(rng() * pool.length)];
  };

  // Procedural arena: seeded obstacle blocks that never cover spawn/core spots.
  function generateArena(seedStr, level, arenaW, arenaH) {
    var rng = makeRng(seedStr + ':level:' + level);
    var obstacles = [];
    var count = 5 + level * 2;
    var guard = 0;
    while (obstacles.length < count && guard++ < 300) {
      var w = 50 + rng() * 110, h = 26 + rng() * 70;
      var x = 40 + rng() * (arenaW - 80 - w), y = 40 + rng() * (arenaH - 80 - h);
      var cx = x + w / 2, cy = y + h / 2;
      if (Math.hypot(cx - arenaW / 2, cy - arenaH / 2) < 150) continue; // keep spawn clear
      var overlaps = obstacles.some(function (o) {
        return x < o.x + o.w + 26 && x + w + 26 > o.x && y < o.y + o.h + 26 && y + h + 26 > o.y;
      });
      if (!overlaps) obstacles.push({ x: x, y: y, w: w, h: h });
    }
    return { obstacles: obstacles, rng: rng };
  }

  var api = {
    DIRS: DIRS, hashSeed: hashSeed, makeRng: makeRng,
    quantizeDirection: quantizeDirection, WardenModel: WardenModel,
    generateArena: generateArena
  };
  global.EchoAI = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
