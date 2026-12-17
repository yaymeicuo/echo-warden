# Echo Warden — The AI That Learns How You Move

An original browser game built for the **Starfield Labs Ultimate AI Game Hackathon**
(30 Nov 2026 – 31 Jan 2027). Collect 12 cores in a procedurally generated arena
while an adaptive AI opponent — the Warden — learns your movement habits in real
time and aims traps where it predicts you will be, not where you are.

**Author:** Will (solo entry, China)
**Playable build:** https://yaymeicuo.github.io/echo-warden/
**Source repository:** https://github.com/yaymeicuo/echo-warden
**Demo video:** submitted to the hackathon as an MP4 upload (animated demo
draft with English captions, ~2:45). The game is fully static, so any static
host works.

## How to play

| Input | Action |
|---|---|
| `WASD` / arrow keys | Move |
| `Space` / `Shift` | Dash (brief invulnerability, 1.4 s cooldown) |
| Hold mouse / drag on touch | Steer toward the pointer |
| Double-click / double-tap | Dash |
| `P` | Pause |

- Grab **12 cores** before the 90-second timer ends to win.
- The Warden telegraphs a blast ring at its predicted position for you ~0.8 s
  ahead. The number in the ring is its prediction confidence. Change direction
  after the telegraph to make it miss (+25 points); get caught and lose 18 HP.
- Pink drones chase you (−12 HP on contact). Every 4 cores the level rises:
  a new seeded arena, faster traps, more drones.
- Enter any **arena seed** on the start screen — the same seed always generates
  the same layouts, which makes runs reproducible for judging and demos.

Run locally with no build step:

```bash
python3 -m http.server 8000
# open http://localhost:8000
```

## Where the AI is

AI matters twice in this project: in the gameplay itself, and in how it was built.

### 1. AI in the gameplay (runtime, fully local, no API)

The Warden in [`ai.js`](ai.js) is a small deterministic model
that runs entirely in the browser — no network calls, no API keys, no cost:

- **Markov habit model.** A first-order Markov chain over 8 movement directions
  learns which direction you tend to choose next, given your current direction
  (continuing straight counts at half weight). Laplace smoothing keeps early
  predictions honest.
- **Prediction.** The expected movement vector from that distribution is blended
  with your current velocity and a coarse 3×3 zone-preference histogram, then
  extrapolated ~0.8 s ahead. Trust in the model grows with the amount of data
  it has seen.
- **Visible learning.** Prediction confidence (the probability mass of the most
  likely next direction, scaled by data volume) is shown in every trap ring and
  in the Warden panel, along with your learned directional bias. Trap radius
  grows with confidence — play predictably and the game literally gets harder;
  feint and vary your movement and its confidence drops.
- **Generated dialogue.** The Warden's taunts are selected from templates keyed
  to model state (learning / hit / miss / level-up) and personalised with your
  favourite direction, so its lines report what the model actually learned.
- **Procedural levels.** Arenas are generated from a seeded RNG (mulberry32):
  obstacle count scales with level, spawn area is always kept clear, and a seed
  string reproduces the exact same layouts.

### 2. AI in the development

| Tool / model | What it did |
|---|---|
| **Muse** (Meta's personal AI agent, Muse Spark model family) | Designed the game concept and mechanics; wrote all HTML/CSS/JavaScript (`index.html`, `styles.css`, `ai.js`, `game.js`); wrote the Warden's dialogue lines; wrote the unit tests in `ai.test.js`; wrote this README, the presentation, and the demo-video script; checked the hackathon rules against official sources; polished gameplay edge cases (dash facing, level-up trap clearing, drone spawn safety, double-tap dash, older-browser canvas fallback); assembled the publish-ready repository package; and produced the captioned animated demo-video draft and presentation PDF (scripted with Python/Pillow/ffmpeg — the video is a labelled simulation of gameplay, not a screen recording). |
| In-game Warden model (hand-written Markov model, see above) | Adaptive opponent, level generation, and state-aware dialogue at runtime. This is original code, not a third-party model or API. |

No other AI tools, models, or APIs were used. No external art, music, fonts, or
libraries: every visual is drawn on `<canvas>` in code and every sound is
synthesised with WebAudio. Nothing in this project uses GTA or any other
third-party IP; it is an original work created during the hackathon build window.

## Architecture

```
index.html          page shell, HUD, Warden panel
styles.css          layout and theme (no frameworks)
ai.js           pure logic: Markov model, prediction, dialogue, level gen
game.js         state, input, physics, rendering, WebAudio
ai.test.js    dependency-free Node tests for ai.js
.nojekyll           serve files as-is on GitHub Pages
```

All asset paths are relative, so the game works under the `/echo-warden/`
GitHub Pages subpath as well as at a domain root.

`ai.js` has no DOM dependencies and exports itself for Node, so the model is
unit-tested headlessly:

```bash
node ai.test.js
```

## Design notes for judges

- **Gameplay:** a 90-second score-attack loop — risk cores near telegraphed
  blasts, dash through danger, and deliberately break your own habits.
- **Use of AI:** the opponent's behaviour is a function of *your* behaviour;
  two players with different habits face measurably different Wardens, and the
  confidence readout makes that learning legible on screen.
- **Technical execution:** static site, zero dependencies, keyboard + mouse +
  touch, frame-rate-independent movement, seeded reproducibility.
- **Code:** model logic isolated from rendering and covered by tests; no keys,
  no backend, nothing to configure.

## License

All rights reserved © 2026 Will. No open-source licence is granted. The code is
published for hackathon judging and play; please do not redistribute or reuse it
without permission.
