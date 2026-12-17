/*
 * Echo Warden — game loop, rendering, input.
 * Architecture: ai.js owns the adaptive model + level generation (pure logic,
 * unit-tested in tests/ai.test.js); this file owns state, physics and drawing.
 * No external assets: every visual is canvas-drawn, every sound is WebAudio.
 */
(function () {
  'use strict';
  var AI = window.EchoAI;
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  // Older browsers (Safari < 16) lack CanvasRenderingContext2D.roundRect.
  if (!ctx.roundRect) {
    CanvasRenderingContext2D.prototype.roundRect = function (x, y, w, h) {
      this.rect(x, y, w, h); return this;
    };
  }
  var W = canvas.width, H = canvas.height;
  var $ = function (id) { return document.getElementById(id); };

  var WIN_CORES = 12, TIME_LIMIT = 90;
  var state = null, keys = {}, pointer = null, soundOn = true, audio = null, lastTs = 0;

  function beep(freq, dur, type) {
    if (!soundOn) return;
    try {
      audio = audio || new (window.AudioContext || window.webkitAudioContext)();
      var o = audio.createOscillator(), g = audio.createGain();
      o.type = type || 'sine'; o.frequency.value = freq;
      g.gain.setValueAtTime(0.08, audio.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + dur);
      o.connect(g).connect(audio.destination); o.start(); o.stop(audio.currentTime + dur);
    } catch (e) { /* audio is optional */ }
  }

  function newGame(seed) {
    var arena = AI.generateArena(seed, 1, W, H);
    return {
      seed: seed, running: false, paused: false, over: false,
      time: TIME_LIMIT, score: 0, cores: 0, level: 1, trapsFired: 0,
      player: { x: W / 2, y: H / 2, vx: 0, vy: 0, faceX: 1, faceY: 0, r: 16, hp: 100, dashCd: 0, dashT: 0, invuln: 0, trail: [] },
      obstacles: arena.obstacles, rng: arena.rng,
      core: null, drones: [], traps: [], particles: [], floaters: [],
      warden: new AI.WardenModel(), trapTimer: 2.2, observeTimer: 0, shake: 0
    };
  }

  function collides(x, y, r) {
    if (x < r || x > W - r || y < r || y > H - r) return true;
    return state.obstacles.some(function (o) {
      var nx = Math.max(o.x, Math.min(x, o.x + o.w));
      var ny = Math.max(o.y, Math.min(y, o.y + o.h));
      return Math.hypot(x - nx, y - ny) < r;
    });
  }

  function spawnCore() {
    for (var i = 0; i < 200; i++) {
      var x = 50 + state.rng() * (W - 100), y = 50 + state.rng() * (H - 100);
      if (!collides(x, y, 26) && Math.hypot(x - state.player.x, y - state.player.y) > 160) {
        state.core = { x: x, y: y, r: 13, pulse: state.rng() * 6 };
        return;
      }
    }
    state.core = { x: W / 2, y: 80, r: 13, pulse: 0 };
  }

  function spawnDrone() {
    var x = 30, y = 30;
    for (var i = 0; i < 40; i++) {
      var edge = Math.floor(state.rng() * 4);
      x = edge === 0 ? 30 : edge === 1 ? W - 30 : 40 + state.rng() * (W - 80);
      y = edge === 2 ? 30 : edge === 3 ? H - 30 : 40 + state.rng() * (H - 80);
      // Never spawn on top of the player or inside an obstacle.
      if (!collides(x, y, 18) && Math.hypot(x - state.player.x, y - state.player.y) > 220) break;
    }
    state.drones.push({ x: x, y: y, vx: 0, vy: 0, r: 14, wobble: state.rng() * 6 });
  }

  function say(event) { $('wardenLine').textContent = '“' + state.warden.line(event, state.rng) + '”'; }

  function floater(x, y, text, color) {
    state.floaters.push({ x: x, y: y, text: text, color: color || '#fff', t: 1.1 });
  }

  function burst(x, y, color, n) {
    for (var i = 0; i < n; i++) {
      var a = state.rng() * Math.PI * 2, s = 40 + state.rng() * 160;
      state.particles.push({ x: x, y: y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, t: 0.55, color: color });
    }
  }

  function start() {
    state = newGame($('seedInput').value.trim() || 'echo-2027');
    state.running = true;
    spawnCore(); spawnDrone();
    $('overlay').classList.add('hidden');
    $('pauseBtn').textContent = 'Pause';
    $('confidence').textContent = '0%';
    $('confidenceBar').style.width = '0%';
    $('bias').textContent = 'none yet';
    $('traps').textContent = '0';
    say('start'); updateHud();
  }

  function endGame(won, reason) {
    if (state.over) return; // win bonus / overlay must only apply once
    state.over = true; state.running = false;
    if (won) state.score += Math.round(state.time) * 10 + state.player.hp * 2;
    $('overlayTitle').textContent = won ? '🏆 You outran the Warden' : '💀 The Warden read you';
    $('overlayText').textContent = reason + ' Final score: ' + state.score +
      ' · Cores: ' + state.cores + '/' + WIN_CORES +
      ' · Traps predicted: ' + state.trapsFired +
      '. Run it back with a new seed — or the same one, moving differently.';
    $('startBtn').textContent = 'Play again';
    $('overlay').classList.remove('hidden');
    say(won ? 'win' : 'lose');
    beep(won ? 880 : 160, 0.5, won ? 'triangle' : 'sawtooth');
    updateHud();
  }

  function levelUp() {
    state.level++;
    var arena = AI.generateArena(state.seed, state.level, W, H);
    state.obstacles = arena.obstacles; state.rng = arena.rng;
    state.traps = []; // telegraphs from the old arena must not carry over
    state.player.x = W / 2; state.player.y = H / 2;
    state.player.vx = 0; state.player.vy = 0; state.player.invuln = 1;
    spawnCore(); spawnDrone(); if (state.level >= 3) spawnDrone();
    say('level'); floater(W / 2, 90, 'LEVEL ' + state.level, '#f472b6');
    beep(660, 0.25, 'triangle');
  }

  function fireTrap() {
    var p = state.player;
    var speed = 265;
    var pred = state.warden.predict(p.x, p.y, p.vx, p.vy, speed, 0.8, W, H);
    var radius = 58 + pred.confidence * 46 + state.level * 4;
    state.traps.push({ x: pred.x, y: pred.y, r: radius, t: 0.75, confidence: pred.confidence });
    state.trapsFired++;
    $('confidence').textContent = Math.round(pred.confidence * 100) + '%';
    $('confidenceBar').style.width = Math.round(pred.confidence * 100) + '%';
    $('bias').textContent = state.warden.favoriteDirection() || 'none yet';
    $('traps').textContent = state.trapsFired;
    if (state.trapsFired % 4 === 0) say('learning');
  }

  function damage(amount, x, y) {
    var p = state.player;
    if (p.invuln > 0 || p.dashT > 0) { floater(p.x, p.y - 30, 'DASHED THROUGH!', '#6ee7ff'); return; }
    p.hp -= amount; p.invuln = 0.9; state.shake = 9;
    burst(x, y, '#f87171', 16); floater(p.x, p.y - 30, '-' + amount + ' HP', '#f87171');
    beep(140, 0.3, 'sawtooth');
    if (p.hp <= 0) endGame(false, 'Your HP hit zero.');
  }

  function update(dt) {
    var p = state.player;
    state.time -= dt;
    if (state.time <= 0) { state.time = 0; endGame(false, 'Time ran out.'); return; }

    // --- input -> desired velocity
    var ax = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
    var ay = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
    if (pointer) {
      var dx = pointer.x - p.x, dy = pointer.y - p.y, d = Math.hypot(dx, dy);
      if (d > 18) { ax = dx / d; ay = dy / d; }
    }
    var mag = Math.hypot(ax, ay) || 1;
    if (ax || ay) { p.faceX = ax / mag; p.faceY = ay / mag; }
    var speed = p.dashT > 0 ? 620 : 265;
    // Dashing with no direction held dashes the way the player last faced,
    // instead of wasting the cooldown standing still.
    var tx = (ax || ay) ? (ax / mag) * speed : (p.dashT > 0 ? p.faceX * speed : 0);
    var ty = (ax || ay) ? (ay / mag) * speed : (p.dashT > 0 ? p.faceY * speed : 0);
    var ease = 1 - Math.pow(0.0001, dt); // frame-rate independent smoothing
    p.vx += (tx - p.vx) * ease; p.vy += (ty - p.vy) * ease;

    // --- move with axis-separated collision (slides along walls)
    var nx = p.x + p.vx * dt, ny = p.y + p.vy * dt;
    if (!collides(nx, p.y, p.r)) p.x = nx;
    if (!collides(p.x, ny, p.r)) p.y = ny;
    p.trail.push({ x: p.x, y: p.y }); if (p.trail.length > 22) p.trail.shift();
    p.dashCd = Math.max(0, p.dashCd - dt);
    p.dashT = Math.max(0, p.dashT - dt);
    p.invuln = Math.max(0, p.invuln - dt);

    // --- the Warden learns from live movement
    state.observeTimer -= dt;
    if (state.observeTimer <= 0) {
      state.observeTimer = 0.12;
      state.warden.observe(p.vx, p.vy, p.x, p.y, W, H, p.dashT > 0);
    }
    state.trapTimer -= dt;
    if (state.trapTimer <= 0) {
      fireTrap();
      state.trapTimer = Math.max(1.15, 2.3 - state.level * 0.28);
    }

    // --- traps detonate
    state.traps = state.traps.filter(function (t) {
      t.t -= dt;
      if (t.t > 0) return true;
      burst(t.x, t.y, '#fb923c', 22);
      if (Math.hypot(p.x - t.x, p.y - t.y) < t.r + p.r * 0.4) { damage(18, t.x, t.y); say('hit'); }
      else { state.score += 25; floater(t.x, t.y, 'MISSED +25', '#6ee7ff'); say('miss'); beep(520, 0.12); }
      return false;
    });
    if (state.over) { updateHud(); return; } // a lethal trap ends the frame

    // --- drones chase with obstacle avoidance steering
    state.drones.forEach(function (dr) {
      dr.wobble += dt * 3;
      var dx2 = p.x - dr.x, dy2 = p.y - dr.y, dist = Math.hypot(dx2, dy2) || 1;
      var ds = 92 + state.level * 16;
      var vx = (dx2 / dist) * ds + Math.cos(dr.wobble) * 26;
      var vy = (dy2 / dist) * ds + Math.sin(dr.wobble) * 26;
      if (!collides(dr.x + vx * dt, dr.y, dr.r)) dr.x += vx * dt; else dr.x -= vx * dt * 0.6;
      if (!collides(dr.x, dr.y + vy * dt, dr.r)) dr.y += vy * dt; else dr.y -= vy * dt * 0.6;
      if (dist < dr.r + p.r) {
        damage(12, dr.x, dr.y);
        dr.x += ((dr.x - p.x) / dist) * 70; dr.y += ((dr.y - p.y) / dist) * 70;
        dr.x = Math.max(dr.r, Math.min(W - dr.r, dr.x));
        dr.y = Math.max(dr.r, Math.min(H - dr.r, dr.y));
      }
    });
    if (state.over) { updateHud(); return; }

    // --- core pickup
    if (state.core && Math.hypot(p.x - state.core.x, p.y - state.core.y) < p.r + state.core.r + 4) {
      state.cores++; state.score += 100;
      burst(state.core.x, state.core.y, '#facc15', 20);
      floater(state.core.x, state.core.y - 24, '+100 CORE', '#facc15');
      beep(980, 0.18, 'triangle'); say('core');
      if (state.cores >= WIN_CORES) { endGame(true, 'You collected all ' + WIN_CORES + ' cores.'); return; }
      if (state.cores % 4 === 0) levelUp(); else spawnCore();
    }

    state.particles = state.particles.filter(function (pt) {
      pt.t -= dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; return pt.t > 0;
    });
    state.floaters = state.floaters.filter(function (f) { f.t -= dt; f.y -= 34 * dt; return f.t > 0; });
    state.shake = Math.max(0, state.shake - dt * 26);
    updateHud();
  }

  function updateHud() {
    $('score').textContent = state.score;
    $('cores').textContent = state.cores + '/' + WIN_CORES;
    $('hp').textContent = Math.max(0, Math.round(state.player.hp));
    $('time').textContent = Math.ceil(state.time);
    $('level').textContent = state.level;
  }

  function draw() {
    ctx.save();
    if (state.shake > 0) ctx.translate((Math.random() - 0.5) * state.shake, (Math.random() - 0.5) * state.shake);
    var bg = ctx.createRadialGradient(W / 2, H / 2, 80, W / 2, H / 2, 640);
    bg.addColorStop(0, '#12204a'); bg.addColorStop(1, '#070d21');
    ctx.fillStyle = bg; ctx.fillRect(-12, -12, W + 24, H + 24);
    ctx.strokeStyle = 'rgba(110,231,255,0.07)';
    for (var gx = 0; gx <= W; gx += 48) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    for (var gy = 0; gy <= H; gy += 48) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }

    state.obstacles.forEach(function (o) {
      ctx.fillStyle = '#1d2c55'; ctx.strokeStyle = '#3a548c';
      ctx.beginPath(); ctx.roundRect(o.x, o.y, o.w, o.h, 10); ctx.fill(); ctx.stroke();
    });

    // predicted traps: telegraph ring shrinks toward detonation
    state.traps.forEach(function (t) {
      var frac = Math.max(0, t.t / 0.75);
      ctx.fillStyle = 'rgba(251,146,60,0.16)';
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r, 0, 7); ctx.fill();
      ctx.strokeStyle = '#fb923c'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(t.x, t.y, t.r * frac, 0, 7); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.font = 'bold 15px system-ui'; ctx.textAlign = 'center';
      ctx.fillText(Math.round(t.confidence * 100) + '%', t.x, t.y + 5);
    });

    if (state.core) {
      var c = state.core, pulse = 1 + Math.sin(performance.now() / 220 + c.pulse) * 0.18;
      ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(performance.now() / 900);
      ctx.fillStyle = '#facc15'; ctx.shadowColor = '#facc15'; ctx.shadowBlur = 24;
      ctx.beginPath();
      for (var i = 0; i < 8; i++) {
        var r = (i % 2 ? c.r * 0.45 : c.r) * pulse, a = (i / 8) * Math.PI * 2;
        ctx[i ? 'lineTo' : 'moveTo'](Math.cos(a) * r, Math.sin(a) * r);
      }
      ctx.closePath(); ctx.fill(); ctx.restore();
    }

    state.drones.forEach(function (dr) {
      ctx.fillStyle = '#f472b6'; ctx.shadowColor = '#f472b6'; ctx.shadowBlur = 16;
      ctx.beginPath(); ctx.arc(dr.x, dr.y, dr.r, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(dr.x, dr.y, 5, 0, 7); ctx.fill();
      ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(dr.x, dr.y, 2.4, 0, 7); ctx.fill();
    });

    var p = state.player;
    p.trail.forEach(function (t, i) {
      ctx.fillStyle = 'rgba(110,231,255,' + (i / p.trail.length * 0.35) + ')';
      ctx.beginPath(); ctx.arc(t.x, t.y, p.r * (i / p.trail.length), 0, 7); ctx.fill();
    });
    if (!(p.invuln > 0 && Math.floor(performance.now() / 90) % 2)) {
      ctx.fillStyle = p.dashT > 0 ? '#a5f3fc' : '#38bdf8';
      ctx.shadowColor = '#38bdf8'; ctx.shadowBlur = 22;
      ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 7); ctx.fill(); ctx.shadowBlur = 0;
      ctx.fillStyle = '#082f49';
      ctx.beginPath(); ctx.arc(p.x - 5, p.y - 3, 3, 0, 7); ctx.arc(p.x + 5, p.y - 3, 3, 0, 7); ctx.fill();
    }
    // dash cooldown arc
    ctx.strokeStyle = p.dashCd <= 0 ? '#6ee7ff' : 'rgba(255,255,255,.25)'; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r + 7, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (1 - p.dashCd / 1.4)); ctx.stroke();

    state.particles.forEach(function (pt) {
      ctx.globalAlpha = Math.max(0, pt.t / 0.55); ctx.fillStyle = pt.color;
      ctx.beginPath(); ctx.arc(pt.x, pt.y, 4, 0, 7); ctx.fill();
    });
    ctx.globalAlpha = 1;
    ctx.font = 'bold 17px system-ui'; ctx.textAlign = 'center';
    state.floaters.forEach(function (f) {
      ctx.globalAlpha = Math.max(0, f.t); ctx.fillStyle = f.color; ctx.fillText(f.text, f.x, f.y);
    });
    ctx.globalAlpha = 1;
    if (state.paused && state.running) {
      ctx.fillStyle = 'rgba(4,8,20,.6)'; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 42px system-ui'; ctx.fillText('PAUSED', W / 2, H / 2);
    }
    ctx.restore();
  }

  function frame(ts) {
    var dt = Math.min(0.033, (ts - lastTs) / 1000 || 0.016);
    lastTs = ts;
    if (state.running && !state.paused) update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  function dash() {
    var p = state.player;
    if (state.running && !state.paused && p.dashCd <= 0) {
      p.dashT = 0.22; p.dashCd = 1.4; beep(720, 0.12, 'sine');
      state.warden.observe(p.vx, p.vy, p.x, p.y, W, H, true);
    }
  }

  var KEYMAP = { KeyW: 'up', ArrowUp: 'up', KeyS: 'down', ArrowDown: 'down', KeyA: 'left', ArrowLeft: 'left', KeyD: 'right', ArrowRight: 'right' };
  window.addEventListener('keydown', function (e) {
    // Typing an arena seed must not steer/dash the player.
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
      if (e.code === 'Enter' && !state.running) start();
      return;
    }
    if (KEYMAP[e.code]) { keys[KEYMAP[e.code]] = true; e.preventDefault(); }
    if (e.code === 'Space' || e.code === 'ShiftLeft' || e.code === 'ShiftRight') { dash(); e.preventDefault(); }
    if (e.code === 'KeyP') togglePause();
    if (e.code === 'Enter' && !state.running) start();
  });
  window.addEventListener('keyup', function (e) { if (KEYMAP[e.code]) keys[KEYMAP[e.code]] = false; });

  function pointerPos(e) {
    var rect = canvas.getBoundingClientRect();
    return { x: (e.clientX - rect.left) * (W / rect.width), y: (e.clientY - rect.top) * (H / rect.height) };
  }
  var lastTap = 0;
  canvas.addEventListener('pointerdown', function (e) {
    var now = performance.now();
    if (now - lastTap < 320) dash(); // double-tap / double-click dash
    lastTap = now;
    pointer = pointerPos(e); canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener('pointermove', function (e) { if (pointer) pointer = pointerPos(e); });
  canvas.addEventListener('pointerup', function () { pointer = null; });
  canvas.addEventListener('pointercancel', function () { pointer = null; });
  canvas.addEventListener('dblclick', dash);

  function togglePause() {
    if (!state.running) return;
    state.paused = !state.paused;
    $('pauseBtn').textContent = state.paused ? 'Resume' : 'Pause';
  }
  $('startBtn').addEventListener('click', start);
  $('restartBtn').addEventListener('click', start);
  $('pauseBtn').addEventListener('click', togglePause);
  $('soundBtn').addEventListener('click', function () {
    soundOn = !soundOn; $('soundBtn').textContent = 'Sound: ' + (soundOn ? 'on' : 'off');
  });

  state = newGame('echo-2027'); spawnCore();
  updateHud();
  requestAnimationFrame(frame);
})();
