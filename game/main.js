'use strict';
/* NEON HOUSE — a neon curling duel, VOLT (you) vs PULSE (AI).
   One canvas, no assets, no network. Draw, guard, take out, sweep hard,
   steal the hammer. Match of 4 or 6 ends, 8 stones a side per end. */

// ---------- constants ----------
const W = 1280, H = 720;
const VOLT = '#a6ff00', VOLT_DIM = '#5d8f00', PULSE = '#ff2d78', PULSE_DIM = '#8f1c47';
const INK = '#e8f0f8', MUTED = '#8fa3ba', PANEL = '#0b1018', LINE = 'rgba(150,180,215,.22)';
const SHEET = { x: 44, y: 148, w: 1192, h: 428 };          // playing surface on screen
const CY = SHEET.y + SHEET.h / 2;                            // centre line y = 362
const HACK_X = 128, RELEASE_X = 252, HOG_X = 768, TEE_X = 1024, BACK_X = 1196;
const R12 = 152, R8 = 102, R4 = 52, RBTN = 15;               // house rings (px)
const STONE_R = 17, FRICTION = 52;                           // px/s^2 ice deceleration
const STONES_PER_END = 8;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot') || '';
let rngState = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rand() { // mulberry32 — deterministic when ?seed= is given
  rngState = (rngState + 0x6D2B79F5) >>> 0;
  let t = rngState;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const dist2 = (ax, ay, bx, by) => (ax - bx) * (ax - bx) + (ay - by) * (ay - by);

// ---------- state ----------
const S = {
  mode: 'menu',            // menu | aim | slide | aiThink | summary | over
  paused: false, muted: false,
  endsTotal: 4, difficulty: 'CLUB',
  end: 1, extraEnd: false, hammer: 'volt',
  score: { volt: 0, pulse: 0 }, endScores: [], // [{volt,pulse,hammer}]
  stones: [], thrown: { volt: 0, pulse: 0 }, turn: 'volt',
  aimY: CY, hackY: CY, spin: 1, charge: 0, chargeDir: 1, charging: false,
  sweeping: false, sweepHeat: 0, status: '', banner: '', bannerT: 0,
  aiTimer: 0, aiPlan: null, lastShotLabel: '', summary: null, winner: null,
  trail: [], brush: [], sparks: [], time: 0, mouse: { x: 640, y: CY, down: false },
  showcase: true,
};
let stoneSeq = 0;
const other = t => t === 'volt' ? 'pulse' : 'volt';
const teamName = t => t === 'volt' ? 'VOLT' : 'PULSE';
const teamColor = t => t === 'volt' ? VOLT : PULSE;

// ---------- audio (all synthesized, no files) ----------
let AC = null, slideGain = null;
function audio() {
  if (AC) { if (AC.state === 'suspended') AC.resume(); return AC; }
  try {
    AC = new (window.AudioContext || window.webkitAudioContext)();
    const len = AC.sampleRate * 1.2, buf = AC.createBuffer(1, len, AC.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = AC.createBufferSource(); src.buffer = buf; src.loop = true;
    const filt = AC.createBiquadFilter(); filt.type = 'bandpass'; filt.frequency.value = 420; filt.Q.value = .7;
    slideGain = AC.createGain(); slideGain.gain.value = 0;
    src.connect(filt).connect(slideGain).connect(AC.destination); src.start();
    AC._noise = buf;
  } catch (e) { AC = null; }
  return AC;
}
function tone(freq, dur, type, vol, when) {
  if (S.muted || !audio()) return;
  const t = AC.currentTime + (when || 0), o = AC.createOscillator(), g = AC.createGain();
  o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
  g.gain.setValueAtTime(vol || .12, t); g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  o.connect(g).connect(AC.destination); o.start(t); o.stop(t + dur + .02);
}
function noiseHit(dur, freq, vol) {
  if (S.muted || !audio()) return;
  const t = AC.currentTime, src = AC.createBufferSource(); src.buffer = AC._noise;
  const f = AC.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = 1.1;
  const g = AC.createGain(); g.gain.setValueAtTime(vol, t);
  g.gain.exponentialRampToValueAtTime(.0001, t + dur);
  src.connect(f).connect(g).connect(AC.destination); src.start(t); src.stop(t + dur + .02);
}
const sfx = {
  click: () => tone(660, .07, 'triangle', .08),
  release: () => { noiseHit(.25, 900, .10); tone(220, .18, 'sine', .05); },
  clack: v => { noiseHit(.09, 2400, clamp(v, .04, .4)); tone(180, .08, 'square', clamp(v * .4, .02, .12)); },
  sweep: () => noiseHit(.16, 1500, .05),
  score: good => [0, 1, 2].forEach(i => tone(good ? [523, 659, 784][i] : [392, 330, 262][i], .28, 'triangle', .12, i * .11)),
  win: () => [523, 659, 784, 1046].forEach((f, i) => tone(f, .4, 'triangle', .13, i * .14)),
};

// ---------- match flow ----------
function newMatch() {
  S.score = { volt: 0, pulse: 0 }; S.endScores = [];
  S.end = 1; S.extraEnd = false; S.hammer = 'volt'; S.winner = null;
  S.showcase = false;
  startEnd();
  S.banner = 'END 1 — YOU HAVE THE HAMMER'; S.bannerT = 2.2;
}
function startEnd() {
  S.stones = []; S.trail = []; S.brush = []; S.sparks = [];
  S.thrown = { volt: 0, pulse: 0 };
  S.turn = other(S.hammer); // non-hammer throws first
  S.summary = null; S.charge = 0; S.charging = false; S.sweeping = false;
  beginTurn();
}
function beginTurn() {
  if (S.thrown.volt >= STONES_PER_END && S.thrown.pulse >= STONES_PER_END) return finishEnd();
  S.aimY = CY; S.hackY = CY; S.spin = 1; S.charge = 0; S.chargeDir = 1;
  if (S.turn === 'volt') {
    S.mode = 'aim';
    S.status = S.thrown.volt === STONES_PER_END - 1 && S.hammer === 'volt'
      ? 'HAMMER STONE — MAKE IT COUNT' : 'YOUR STONE — HOLD TO CHARGE';
  } else {
    S.mode = 'aiThink'; S.aiTimer = .9; S.aiPlan = planAiShot();
    S.status = 'PULSE SKIP IS READING THE HOUSE…';
  }
}
function launch(team, aimY, speed, spin, fromY) {
  const sx = HACK_X, sy = fromY == null ? CY : fromY;
  const ang = Math.atan2(aimY - sy, TEE_X - sx);
  const st = {
    id: ++stoneSeq, team, x: sx, y: sy,
    vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed,
    spin, angle: 0, live: true, touched: false, counted: false,
  };
  S.stones.push(st); S.thrown[team]++;
  S.mode = 'slide'; S.sweeping = false; S.sweepHeat = 0;
  S.status = team === 'volt' ? 'STONE AWAY — HOLD TO SWEEP!' : 'PULSE STONE AWAY…';
  sfx.release();
  return st;
}
function scoreEnd(stones) {
  // Only the team owning the stone nearest the button scores: one point per
  // stone in the house that beats the opponent's best.
  const inHouse = stones.filter(s => s.live && dist2(s.x, s.y, TEE_X, CY) <= (R12 + STONE_R) ** 2)
    .map(s => ({ s, d: Math.sqrt(dist2(s.x, s.y, TEE_X, CY)) }))
    .sort((a, b) => a.d - b.d);
  if (!inHouse.length) return { team: null, points: 0, counting: [] };
  const winner = inHouse[0].s.team;
  const oppBest = inHouse.find(e => e.s.team !== winner);
  const counting = inHouse.filter(e => e.s.team === winner && (!oppBest || e.d < oppBest.d));
  return { team: winner, points: counting.length, counting: counting.map(e => e.s) };
}
function finishEnd() {
  const r = scoreEnd(S.stones);
  r.counting.forEach(s => { s.counted = true; });
  S.score.volt += r.team === 'volt' ? r.points : 0;
  S.score.pulse += r.team === 'pulse' ? r.points : 0;
  S.endScores.push({ volt: r.team === 'volt' ? r.points : 0, pulse: r.team === 'pulse' ? r.points : 0, hammer: S.hammer });
  // Hammer: blank end keeps it; otherwise the team scored against takes it.
  const nextHammer = r.team ? other(r.team) : S.hammer;
  S.summary = { ...r, nextHammer };
  const lastEnd = S.end >= S.endsTotal;
  if (lastEnd && S.score.volt !== S.score.pulse) {
    S.winner = S.score.volt > S.score.pulse ? 'volt' : 'pulse';
    S.mode = 'over'; S.status = teamName(S.winner) + ' TAKES THE MATCH';
    if (S.winner === 'volt') sfx.win(); else sfx.score(false);
  } else {
    S.mode = 'summary';
    S.status = lastEnd ? 'TIED — EXTRA END!' : 'END ' + S.end + ' COMPLETE';
    if (r.team) sfx.score(r.team === 'volt');
  }
}
function nextEnd() {
  S.hammer = S.summary.nextHammer;
  if (S.end >= S.endsTotal) { S.extraEnd = true; S.endsTotal++; }
  S.end++;
  startEnd();
  S.banner = (S.extraEnd && S.end === S.endsTotal ? 'EXTRA END' : 'END ' + S.end) +
    ' — ' + (S.hammer === 'volt' ? 'YOU HAVE' : 'PULSE HAS') + ' THE HAMMER';
  S.bannerT = 2.2;
}

// ---------- AI skip ----------
function planAiShot() {
  const diff = S.difficulty;
  const errAim = { ROOKIE: 46, CLUB: 24, SKIP: 11 }[diff];
  const errSpd = { ROOKIE: 26, CLUB: 14, SKIP: 7 }[diff];
  const gauss = () => (rand() + rand() + rand() - 1.5) / 1.5;
  const live = S.stones.filter(s => s.live);
  const byDist = [...live].sort((a, b) => dist2(a.x, a.y, TEE_X, CY) - dist2(b.x, b.y, TEE_X, CY));
  const shot = byDist.find(s => dist2(s.x, s.y, TEE_X, CY) <= (R12 + STONE_R) ** 2);
  const mineLeft = STONES_PER_END - S.thrown.pulse;
  const spinPick = () => (rand() < .5 ? -1 : 1) * (diff === 'ROOKIE' && rand() < .4 ? 2 : 1);
  // Speed that stops a stone at x (from the hack), before curl/sweep.
  const stopSpeed = x => Math.sqrt(2 * FRICTION * Math.max(60, x - HACK_X));
  let label, aimY, speed, spin = spinPick();
  const smart = diff !== 'ROOKIE' || rand() < .45;
  if (shot && shot.team === 'volt' && smart && (mineLeft <= 3 || rand() < (diff === 'SKIP' ? .72 : .55))) {
    // Takeout: hit the shot stone full enough to remove it, stay if possible.
    label = 'TAKEOUT';
    aimY = shot.y + gauss() * errAim * .7;
    speed = stopSpeed(shot.x) + (diff === 'SKIP' ? 95 : 125) + gauss() * errSpd;
    spin = shot.y > CY ? -1 : 1;
  } else if (shot && shot.team === 'pulse' && smart && mineLeft > 1 && rand() < .75) {
    // Guard our shot stone: park one in front of the house on its line.
    label = 'GUARD';
    aimY = CY + (shot.y - CY) * .55 + gauss() * errAim;
    speed = stopSpeed(HOG_X + 92 + rand() * 40) + gauss() * errSpd;
  } else if (shot && shot.team === 'pulse' && diff === 'SKIP' && mineLeft === 1) {
    label = 'DRAW FOR TWO';
    aimY = CY + (shot.y > CY ? -34 : 34) + gauss() * errAim;
    speed = stopSpeed(TEE_X - 6) + gauss() * errSpd;
  } else {
    // Draw: to the button, or freeze onto a friendly stone late.
    const friend = byDist.find(s => s.team === 'pulse' && s.x < TEE_X - 30);
    if (friend && diff === 'SKIP' && mineLeft <= 2 && rand() < .6) {
      label = 'FREEZE';
      aimY = friend.y + gauss() * errAim * .6;
      speed = stopSpeed(friend.x - STONE_R * 2 + 4) + 12 + gauss() * errSpd * .7;
    } else {
      label = 'DRAW';
      aimY = CY + gauss() * errAim + (diff === 'ROOKIE' ? gauss() * 40 : 0);
      speed = stopSpeed(TEE_X + gauss() * 26) + gauss() * errSpd;
    }
  }
  // Compensate aim for the curl this spin will add, so good skips hit lines.
  aimY -= spin * 30;
  return { label, aimY: clamp(aimY, CY - 190, CY + 190), speed: clamp(speed, 190, 540), spin };
}

// ---------- physics ----------
function stepStone(st, dt, sweeping) {
  const sp = Math.hypot(st.vx, st.vy);
  if (sp <= 0) return;
  const ux = st.vx / sp, uy = st.vy / sp;
  // Curl: lateral bend in the spin direction, stronger as the stone slows.
  const curlK = st.spin * 6.5 * clamp(1.25 - sp / 400, .28, 1.1) * (sweeping ? .35 : 1);
  st.vx += -uy * curlK * dt;
  st.vy += ux * curlK * dt;
  const decel = FRICTION * (sweeping ? .52 : 1);
  const nsp = Math.max(0, sp - decel * dt);
  const cur = Math.hypot(st.vx, st.vy) || 1;
  st.vx = st.vx / cur * nsp; st.vy = st.vy / cur * nsp;
  st.x += st.vx * dt; st.y += st.vy * dt;
  st.angle += st.spin * dt * clamp(sp / 160, .2, 1.6);
}
function collide(a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy, min = STONE_R * 2;
  if (d2 >= min * min || d2 === 0) return;
  const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, overlap = min - d;
  a.x -= nx * overlap / 2; a.y -= ny * overlap / 2;
  b.x += nx * overlap / 2; b.y += ny * overlap / 2;
  const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
  if (rel <= 0) return;
  const rest = .92; // granite is lively, not perfectly elastic
  const imp = rel * (1 + rest) / 2;
  a.vx -= imp * nx; a.vy -= imp * ny;
  b.vx += imp * nx; b.vy += imp * ny;
  a.touched = b.touched = true;
  sfx.clack(rel / 260);
  for (let i = 0; i < 7; i++) S.sparks.push({
    x: a.x + nx * STONE_R, y: a.y + ny * STONE_R,
    vx: (rand() - .5) * 130, vy: (rand() - .5) * 130, life: .32,
    color: rel > 120 ? '#ffffff' : teamColor(a.team),
  });
}
function physics(dt) {
  const moving = S.stones.filter(s => s.live && Math.hypot(s.vx, s.vy) > 0);
  const lead = moving.sort((a, b) => b.x - a.x)[0];
  const playerSweep = S.sweeping && lead && lead.team === 'volt';
  const aiSweep = lead && lead.team === 'pulse' && lead.x > HOG_X - 260 &&
    Math.hypot(lead.vx, lead.vy) < 150 && S.difficulty !== 'ROOKIE';
  const sweepingNow = !!(playerSweep || aiSweep);
  S.sweepHeat = clamp(S.sweepHeat + (sweepingNow ? dt * 2.4 : -dt * 1.6), 0, 1);
  const sub = 4, h = dt / sub;
  for (let i = 0; i < sub; i++) {
    for (const st of S.stones) {
      if (!st.live) continue;
      stepStone(st, h, sweepingNow && st === lead);
    }
    const live = S.stones.filter(s => s.live);
    for (let a = 0; a < live.length; a++)
      for (let b = a + 1; b < live.length; b++) collide(live[a], live[b]);
  }
  if (lead && Math.hypot(lead.vx, lead.vy) > 8) {
    S.trail.push({ x: lead.x, y: lead.y, team: lead.team, life: 1 });
    if (S.trail.length > 420) S.trail.shift();
    if (sweepingNow) {
      const sp = Math.hypot(lead.vx, lead.vy), ux = lead.vx / sp, uy = lead.vy / sp;
      for (const side of [-1, 1]) S.brush.push({
        x: lead.x + ux * 34 - uy * side * 15, y: lead.y + uy * 34 + ux * side * 15,
        a: Math.atan2(uy, ux), life: 1, team: lead.team,
      });
      if (S.brush.length > 520) S.brush.splice(0, S.brush.length - 520);
      if (Math.random() < dt * 7) sfx.sweep();
      S.status = lead.team === 'volt' ? 'SWEEPING HARD! +CARRY' : 'PULSE SWEEPERS AT WORK…';
    }
  }
  if (slideGain) slideGain.gain.value = S.muted ? 0 :
    clamp((lead ? Math.hypot(lead.vx, lead.vy) : 0) / 900, 0, .16);
  const anyMoving = S.stones.some(s => s.live && Math.hypot(s.vx, s.vy) > 2.5);
  if (!anyMoving && S.mode === 'slide') settleStones();
}
function settleStones() {
  for (const st of S.stones) {
    if (!st.live) continue;
    st.vx = st.vy = 0;
    const outSide = st.y < SHEET.y + 6 || st.y > SHEET.y + SHEET.h - 6;
    const pastBack = st.x - STONE_R > BACK_X;
    const shortOfHog = st.x + STONE_R < HOG_X && !st.touched;
    if (outSide || pastBack || shortOfHog) {
      st.live = false;
      S.banner = shortOfHog ? 'HOGGED — STONE REMOVED' : 'OUT OF PLAY';
      S.bannerT = 1.4;
    }
  }
  S.sweeping = false;
  if (slideGain) slideGain.gain.value = 0;
  S.turn = other(S.turn);
  beginTurn();
}
function predictPath(aimY, speed, spin, fromY) {
  // Ghost line for aiming: same integrator, no collisions, stops at rest.
  const ghost = { x: HACK_X, y: fromY, vx: 0, vy: 0, spin, angle: 0 };
  const ang = Math.atan2(aimY - fromY, TEE_X - HACK_X);
  ghost.vx = Math.cos(ang) * speed; ghost.vy = Math.sin(ang) * speed;
  const pts = [];
  for (let i = 0; i < 900; i++) {
    stepStone(ghost, 1 / 60, false);
    if (i % 7 === 0) pts.push({ x: ghost.x, y: ghost.y });
    if (Math.hypot(ghost.vx, ghost.vy) <= 0 || ghost.x > BACK_X + 30) break;
  }
  pts.push({ x: ghost.x, y: ghost.y });
  return pts;
}
const chargeSpeed = c => 150 + 395 * c;

// ---------- staged scenes (opening showcase + screenshot staging) ----------
function place(team, x, y, spin) {
  const st = { id: ++stoneSeq, team, x, y, vx: 0, vy: 0, spin: spin || 1, angle: rand() * 6, live: true, touched: true, counted: false };
  S.stones.push(st); return st;
}
function fakeTrail(team, x0, y0, x1, y1, bend) {
  for (let i = 0; i <= 90; i++) {
    const t = i / 90;
    const x = x0 + (x1 - x0) * t, y = y0 + (y1 - y0) * t + Math.sin(t * Math.PI) * bend;
    S.trail.push({ x, y, team, life: .35 + t * .65 });
    if (t > .55 && i % 2 === 0) for (const side of [-1, 1])
      S.brush.push({ x: x + 26, y: y + side * 15, a: 0, life: .4 + t * .6, team });
  }
}
function stageScene(kind) {
  S.stones = []; S.trail = []; S.brush = []; S.sparks = [];
  S.score = { volt: 2, pulse: 1 }; S.end = 2; S.endsTotal = 4; S.hammer = 'volt';
  S.thrown = { volt: 5, pulse: 6 }; S.turn = 'volt'; S.showcase = true;
  place('pulse', TEE_X + 58, CY - 92); place('pulse', TEE_X - 52, CY + 74);
  place('volt', TEE_X - 128, CY + 26); place('pulse', TEE_X + 16, CY + 30);
  const shotStone = place('volt', TEE_X - 14, CY - 8); shotStone.counted = kind === 'summary';
  if (kind === 'opening' || kind === 'sweeping') {
    const live = place('volt', HOG_X - 34, CY - 44);
    live.vx = 210; live.spin = 1;
    fakeTrail('volt', HACK_X + 10, CY + 6, live.x - 20, live.y + 4, 26);
    S.sweepHeat = 1; S.status = 'SWEEPING HARD!';
    S.mode = kind === 'opening' ? 'menu' : 'slide';
    if (kind === 'sweeping') { S.thrown = { volt: 6, pulse: 6 }; S.showcase = false; }
  } else if (kind === 'aiming') {
    S.mode = 'aim'; S.showcase = false; S.aimY = CY - 62; S.spin = 2; S.charge = .42;
    S.status = 'YOUR STONE — HOLD TO CHARGE';
  } else if (kind === 'summary') {
    S.mode = 'summary'; S.showcase = false;
    S.end = 3; S.score = { volt: 4, pulse: 2 };
    S.endScores = [
      { volt: 2, pulse: 0, hammer: 'volt' },
      { volt: 0, pulse: 1, hammer: 'pulse' },
      { volt: 2, pulse: 0, hammer: 'volt' },
    ];
    S.thrown = { volt: 8, pulse: 8 };
    S.summary = { team: 'volt', points: 2, counting: [shotStone], nextHammer: 'pulse' };
    S.status = 'END 3 COMPLETE';
    fakeTrail('volt', HACK_X + 10, CY + 4, TEE_X - 40, CY - 6, 22);
  }
}

// ---------- drawing ----------
const cv = document.getElementById('rink'), ctx = cv.getContext('2d');
let buttons = [];
function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function text(str, x, y, size, color, align, weight, spacing) {
  ctx.font = (weight || 700) + ' ' + size + 'px "Segoe UI", system-ui, Arial, sans-serif';
  ctx.fillStyle = color; ctx.textAlign = align || 'left'; ctx.textBaseline = 'middle';
  if (spacing) { try { ctx.letterSpacing = spacing + 'px'; } catch (e) { /* older canvas */ } }
  ctx.fillText(str, x, y);
  if (spacing) { try { ctx.letterSpacing = '0px'; } catch (e) { /* noop */ } }
}
function button(id, x, y, w, h, label, opts) {
  const o = opts || {};
  buttons.push({ id, x, y, w, h });
  const hover = S.mouse.x >= x && S.mouse.x <= x + w && S.mouse.y >= y && S.mouse.y <= y + h;
  rr(x, y, w, h, o.r || 9);
  ctx.fillStyle = o.fill || (hover ? '#1a2434' : '#111927'); ctx.fill();
  ctx.strokeStyle = o.stroke || LINE; ctx.lineWidth = o.active ? 2 : 1; ctx.stroke();
  text(label, x + w / 2, y + h / 2 + 1, o.size || 14, o.color || INK, 'center', 800, 1);
}
function drawBackground() {
  const g = ctx.createRadialGradient(1024, CY, 60, 640, 360, 900);
  g.addColorStop(0, '#101827'); g.addColorStop(.55, '#070b12'); g.addColorStop(1, '#04060a');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}
function drawHud() {
  // VOLT panel (left)
  rr(44, 22, 472, 76, 14); ctx.fillStyle = PANEL; ctx.fill();
  ctx.strokeStyle = S.hammer === 'volt' ? VOLT : LINE; ctx.lineWidth = S.hammer === 'volt' ? 2 : 1; ctx.stroke();
  ctx.beginPath(); ctx.arc(72, 60, 7, 0, 7); ctx.fillStyle = VOLT; ctx.shadowColor = VOLT; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0;
  text('VOLT', 92, 47, 27, VOLT, 'left', 800, 2);
  text('YOU', 176, 47, 12, MUTED, 'left', 700, 2);
  if (S.hammer === 'volt') {
    rr(212, 34, 104, 24, 6); ctx.fillStyle = VOLT; ctx.fill();
    text('⚒ HAMMER', 264, 47, 13, '#101a00', 'center', 900, 1);
  }
  for (let i = 0; i < STONES_PER_END; i++) {
    ctx.beginPath(); ctx.arc(98 + i * 22, 78, 6, 0, 7);
    ctx.fillStyle = i < STONES_PER_END - S.thrown.volt ? VOLT : '#232f40'; ctx.fill();
  }
  text(String(S.score.volt), 486, 62, 52, INK, 'right', 300);
  // centre: end + status
  rr(532, 22, 216, 76, 14); ctx.fillStyle = PANEL; ctx.fill(); ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.stroke();
  text('NEON HOUSE', 640, 38, 12, MUTED, 'center', 700, 4);
  text('END  ' + S.end + ' / ' + S.endsTotal, 640, 62, 27, INK, 'center', 700, 1);
  text(S.status || '', 640, 86, (S.status||'').length > 27 ? 10.5 : 12, S.sweepHeat > .4 ? VOLT : MUTED, 'center', 800, 1);
  // PULSE panel (right)
  rr(764, 22, 472, 76, 14); ctx.fillStyle = PANEL; ctx.fill();
  ctx.strokeStyle = S.hammer === 'pulse' ? PULSE : LINE; ctx.lineWidth = S.hammer === 'pulse' ? 2 : 1; ctx.stroke();
  text(String(S.score.pulse), 794, 62, 52, INK, 'left', 300);
  text('PULSE', 1188, 47, 27, PULSE, 'right', 800, 2);
  text('AI · ' + S.difficulty, 1084, 47, 12, MUTED, 'right', 700, 2);
  if (S.hammer === 'pulse') {
    rr(964, 34, 104, 24, 6); ctx.fillStyle = PULSE; ctx.fill();
    text('⚒ HAMMER', 1016, 47, 13, '#1c0210', 'center', 900, 1);
  }
  for (let i = 0; i < STONES_PER_END; i++) {
    ctx.beginPath(); ctx.arc(1182 - i * 22, 78, 6, 0, 7);
    ctx.fillStyle = i < STONES_PER_END - S.thrown.pulse ? PULSE : '#232f40'; ctx.fill();
  }
  ctx.beginPath(); ctx.arc(1208, 60, 7, 0, 7); ctx.fillStyle = PULSE; ctx.shadowColor = PULSE; ctx.shadowBlur = 12; ctx.fill(); ctx.shadowBlur = 0;
  button('sfx', 1036, 108, 62, 26, S.muted ? 'SFX OFF' : 'SFX ON', { size: 11, r: 7 });
  button('pause', 1106, 108, 62, 26, S.paused ? 'RESUME' : 'PAUSE', { size: 11, r: 7 });
  button('reset', 1176, 108, 60, 26, 'RESET', { size: 11, r: 7 });
}
function drawSheet() {
  rr(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18);
  const g = ctx.createLinearGradient(SHEET.x, 0, SHEET.x + SHEET.w, 0);
  g.addColorStop(0, '#0a111c'); g.addColorStop(.62, '#0d1624'); g.addColorStop(1, '#101b2c');
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(150,180,215,.28)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.save(); rr(SHEET.x, SHEET.y, SHEET.w, SHEET.h, 18); ctx.clip();
  // ice sheen bands + pebble grain
  ctx.fillStyle = 'rgba(190,220,255,.035)';
  for (const bx of [300, 560, 830]) {
    ctx.beginPath(); ctx.moveTo(bx, SHEET.y + SHEET.h); ctx.lineTo(bx + 130, SHEET.y);
    ctx.lineTo(bx + 205, SHEET.y); ctx.lineTo(bx + 75, SHEET.y + SHEET.h); ctx.closePath(); ctx.fill();
  }
  ctx.fillStyle = 'rgba(200,225,255,.05)';
  for (let i = 0; i < 110; i++) {
    const px = SHEET.x + ((i * 613) % SHEET.w), py = SHEET.y + ((i * 389) % SHEET.h);
    ctx.fillRect(px, py, 2, 1);
  }
  // lines
  const vline = (x, color, w, dash) => {
    ctx.beginPath(); ctx.setLineDash(dash || []); ctx.moveTo(x, SHEET.y + 8); ctx.lineTo(x, SHEET.y + SHEET.h - 8);
    ctx.strokeStyle = color; ctx.lineWidth = w; ctx.stroke(); ctx.setLineDash([]);
  };
  vline(RELEASE_X, 'rgba(166,255,0,.55)', 2);
  vline(HOG_X, 'rgba(255,45,120,.6)', 2.5);
  vline(TEE_X, 'rgba(220,235,255,.35)', 1.5);
  vline(BACK_X, 'rgba(220,235,255,.4)', 1.5, [6, 7]);
  ctx.beginPath(); ctx.moveTo(SHEET.x + 14, CY); ctx.lineTo(SHEET.x + SHEET.w - 14, CY);
  ctx.strokeStyle = 'rgba(220,235,255,.16)'; ctx.lineWidth = 1.5; ctx.stroke();
  // hack
  ctx.strokeStyle = 'rgba(220,235,255,.5)'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(HACK_X - 26, CY - 66); ctx.lineTo(HACK_X - 26, CY + 66); ctx.stroke();
  ctx.beginPath(); ctx.moveTo(HACK_X - 34, CY - 10); ctx.lineTo(HACK_X - 18, CY - 10);
  ctx.moveTo(HACK_X - 34, CY + 10); ctx.lineTo(HACK_X - 18, CY + 10); ctx.stroke();
  text('RELEASE', RELEASE_X, SHEET.y + 20, 11, 'rgba(166,255,0,.75)', 'center', 800, 2);
  text('HOG LINE', HOG_X, SHEET.y + 20, 11, 'rgba(255,90,150,.9)', 'center', 800, 2);
  text('BACK', BACK_X, SHEET.y + 20, 11, MUTED, 'center', 800, 2);
  text('TEE', TEE_X, SHEET.y + SHEET.h - 18, 11, MUTED, 'center', 800, 2);
  text('NEON HOUSE', 430, CY + 4, 64, 'rgba(190,220,255,.055)', 'center', 900, 6);
  // house rings
  const ring = (r, fill, stroke) => {
    ctx.beginPath(); ctx.arc(TEE_X, CY, r, 0, 7);
    if (fill) { ctx.fillStyle = fill; ctx.fill(); }
    ctx.strokeStyle = stroke; ctx.lineWidth = 2; ctx.stroke();
  };
  ring(R12, 'rgba(70,100,140,.20)', 'rgba(200,225,255,.55)');
  ring(R8, 'rgba(10,16,26,.55)', 'rgba(200,225,255,.4)');
  ring(R4, 'rgba(70,100,140,.28)', 'rgba(200,225,255,.5)');
  ctx.beginPath(); ctx.arc(TEE_X, CY, RBTN, 0, 7);
  ctx.fillStyle = '#e9f4ff'; ctx.shadowColor = '#cfe8ff'; ctx.shadowBlur = 14; ctx.fill(); ctx.shadowBlur = 0;
  text('12 FT', TEE_X, CY - R12 + 16, 11, MUTED, 'center', 700, 1);
  text('8 FT', TEE_X, CY - R8 + 15, 11, MUTED, 'center', 700, 1);
  text('4 FT', TEE_X, CY - R4 + 14, 11, MUTED, 'center', 700, 1);
  ctx.restore();
}
function drawTrailAndBrush() {
  for (const t of S.trail) {
    ctx.beginPath(); ctx.arc(t.x, t.y, 3.2, 0, 7);
    ctx.fillStyle = t.team === 'volt' ? 'rgba(166,255,0,' + (.34 * t.life) + ')' : 'rgba(255,45,120,' + (.3 * t.life) + ')';
    ctx.fill();
  }
  for (const b of S.brush) {
    ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.a);
    ctx.strokeStyle = b.team === 'volt' ? 'rgba(210,255,140,' + (.75 * b.life) + ')' : 'rgba(255,150,190,' + (.7 * b.life) + ')';
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(-9, -5); ctx.lineTo(9, 5); ctx.stroke();
    ctx.restore();
  }
}
function drawStone(st) {
  const c = teamColor(st.team), dim = st.team === 'volt' ? VOLT_DIM : PULSE_DIM;
  ctx.beginPath(); ctx.ellipse(st.x + 3, st.y + 6, STONE_R, STONE_R * .82, 0, 0, 7);
  ctx.fillStyle = 'rgba(0,0,0,.5)'; ctx.fill();
  const g = ctx.createRadialGradient(st.x - 6, st.y - 7, 3, st.x, st.y, STONE_R + 2);
  g.addColorStop(0, '#3a4a5f'); g.addColorStop(.7, '#1b2635'); g.addColorStop(1, '#0d141f');
  ctx.beginPath(); ctx.arc(st.x, st.y, STONE_R, 0, 7); ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = c; ctx.lineWidth = 3.4; ctx.shadowColor = c; ctx.shadowBlur = 13; ctx.stroke(); ctx.shadowBlur = 0;
  ctx.beginPath(); ctx.arc(st.x, st.y, STONE_R - 6.5, 0, 7);
  ctx.strokeStyle = dim; ctx.lineWidth = 1.4; ctx.stroke();
  // handle, rotated by spin
  ctx.save(); ctx.translate(st.x, st.y); ctx.rotate(st.angle);
  rr(-9, -3.4, 18, 6.8, 3.4); ctx.fillStyle = c; ctx.fill();
  ctx.restore();
  if (st.counted) {
    ctx.beginPath(); ctx.arc(st.x, st.y, STONE_R + 7 + Math.sin(S.time * 4) * 1.6, 0, 7);
    ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.setLineDash([5, 5]); ctx.stroke(); ctx.setLineDash([]);
  }
}
function drawAim() {
  if (S.mode !== 'aim') return;
  const speed = S.charging ? chargeSpeed(S.charge) : chargeSpeed(.42);
  const pts = predictPath(S.aimY, speed, S.spin, S.hackY);
  pts.forEach((p, i) => {
    ctx.beginPath(); ctx.arc(p.x, p.y, 3.4, 0, 7);
    ctx.fillStyle = 'rgba(166,255,0,' + clamp(.95 - i / pts.length, .15, .95) + ')'; ctx.fill();
  });
  const end = pts[pts.length - 1];
  ctx.beginPath(); ctx.arc(end.x, end.y, STONE_R, 0, 7);
  ctx.strokeStyle = 'rgba(166,255,0,.85)'; ctx.lineWidth = 2; ctx.setLineDash([6, 5]); ctx.stroke(); ctx.setLineDash([]);
  // broom target at aim point
  ctx.strokeStyle = VOLT; ctx.lineWidth = 2.4;
  ctx.beginPath(); ctx.moveTo(TEE_X - 13, S.aimY); ctx.lineTo(TEE_X + 13, S.aimY);
  ctx.moveTo(TEE_X, S.aimY - 13); ctx.lineTo(TEE_X, S.aimY + 13); ctx.stroke();
  // stone waiting in the hack
  drawStone({ x: HACK_X, y: S.hackY, team: 'volt', angle: S.spin * .5, counted: false });
  text('AIM', TEE_X + 40, S.aimY - 4, 11, VOLT, 'left', 900, 2);
}
function drawSweepers() {
  const lead = S.stones.filter(s => s.live && Math.hypot(s.vx, s.vy) > 8).sort((a, b) => b.x - a.x)[0];
  const staged = SHOT === 'sweeping' || (S.mode === 'menu' && S.showcase);
  const target = lead || (staged ? S.stones[S.stones.length - 1] : null);
  if (!target || S.sweepHeat < .25) return;
  const wig = Math.sin(S.time * 26) * 7;
  for (const side of [-1, 1]) {
    const bx = target.x + 40, by = target.y + side * 22 + wig * side;
    ctx.save(); ctx.translate(bx, by); ctx.rotate(side * .5 + wig * .012);
    rr(-4, -15, 8, 30, 3); ctx.fillStyle = teamColor(target.team); ctx.shadowColor = teamColor(target.team); ctx.shadowBlur = 10; ctx.fill(); ctx.shadowBlur = 0;
    ctx.restore();
  }
  const label = 'SWEEPING · +CARRY';
  ctx.font = '800 13px "Segoe UI", Arial, sans-serif';
  const w = ctx.measureText(label).width + 26;
  rr(target.x - w / 2, target.y - 62, w, 26, 7);
  ctx.fillStyle = 'rgba(8,14,6,.92)'; ctx.fill(); ctx.strokeStyle = VOLT; ctx.lineWidth = 1.6; ctx.stroke();
  text(label, target.x, target.y - 48, 13, VOLT, 'center', 800, 1);
}
function drawBottomBar() {
  rr(44, 604, 1192, 92, 16); ctx.fillStyle = PANEL; ctx.fill(); ctx.strokeStyle = LINE; ctx.lineWidth = 1; ctx.stroke();
  text('CURL', 72, 632, 12, MUTED, 'left', 800, 2);
  [-2, -1, 0, 1, 2].forEach((v, i) => {
    const x = 122 + i * 46;
    button('curl' + v, x, 614, 40, 36, v === 0 ? '—' : (v < 0 ? '↺'.repeat(-v) : '↻'.repeat(v)), {
      size: 15, active: S.spin === v,
      fill: S.spin === v ? VOLT : undefined, color: S.spin === v ? '#101a00' : INK,
      stroke: S.spin === v ? VOLT : LINE,
    });
  });
  text('Q / E or wheel', 122, 670, 11, MUTED, 'left', 600);
  // weight meter
  text('WEIGHT', 372, 632, 12, MUTED, 'left', 800, 2);
  const mx = 372, mw = 300;
  rr(mx, 646, mw, 14, 7); ctx.fillStyle = '#1a2434'; ctx.fill();
  const zones = [[.31, 'GUARD'], [.40, 'DRAW'], [.58, 'HIT'], [.74, 'TAKEOUT']];
  const grad = ctx.createLinearGradient(mx, 0, mx + mw, 0);
  grad.addColorStop(0, VOLT); grad.addColorStop(.62, '#ffd400'); grad.addColorStop(1, PULSE);
  if (S.charge > 0) { rr(mx, 646, Math.max(14, mw * S.charge), 14, 7); ctx.fillStyle = grad; ctx.fill(); }
  zones.forEach(([z, lab], i) => {
    ctx.fillStyle = 'rgba(230,240,255,.55)'; ctx.fillRect(mx + mw * z, 644, 2, 18);
    text(lab, mx + mw * z, i % 2 ? 688 : 674, 10, MUTED, 'center', 800, 1);
  });
  const wLabel = S.charge < .36 ? 'GUARD WEIGHT' : S.charge < .50 ? 'DRAW WEIGHT' : S.charge < .66 ? 'HIT WEIGHT' : 'TAKEOUT!';
  text(S.mode === 'aim' ? wLabel : '', mx + mw + 14, 653, 14, VOLT, 'left', 900, 1);
  // controls legend
  const lx = 812;
  text('MOUSE / ↑↓  AIM', lx, 628, 12.5, INK, 'left', 700);
  text('A / D  HACK        Q / E  CURL', lx, 652, 12.5, INK, 'left', 700);
  text('HOLD CLICK / SPACE  CHARGE → RELEASE = THROW', lx, 676, 12.5, INK, 'left', 700);
  // context action button
  let label = '—';
  if (S.mode === 'menu') label = 'PLAY MATCH ▸';
  else if (S.mode === 'aim') label = S.charging ? 'RELEASE!' : 'HOLD TO CHARGE';
  else if (S.mode === 'slide') label = S.sweepHeat > .3 ? 'SWEEPING!' : 'HOLD = SWEEP';
  else if (S.mode === 'aiThink') label = 'PULSE THINKING…';
  else if (S.mode === 'summary') label = 'NEXT END ▸';
  else if (S.mode === 'over') label = 'REMATCH ▸';
  button('action', 1064, 622, 158, 44, label, {
    size: 15, fill: '#f2f6fb', color: '#0a0f16', stroke: '#f2f6fb', r: 11,
  });
}
function drawMenuCard() {
  const x = 70, y = 188, w = 372, h = 372;
  rr(x, y, w, h, 18); ctx.fillStyle = 'rgba(6,10,16,.88)'; ctx.fill();
  ctx.strokeStyle = 'rgba(166,255,0,.45)'; ctx.lineWidth = 1.6; ctx.stroke();
  text('NEON', x + 30, y + 46, 52, INK, 'left', 900, 2);
  text('HOUSE', x + 30, y + 96, 52, VOLT, 'left', 900, 2);
  text('VOLT vs PULSE · a curling duel under neon', x + 30, y + 130, 14.5, MUTED, 'left', 600);
  text('Draw to the button. Guard your shot stone.', x + 30, y + 154, 14, INK, 'left', 600);
  text('Take out theirs. Sweep like you mean it.', x + 30, y + 176, 14, INK, 'left', 600);
  text('ENDS', x + 30, y + 206, 11, MUTED, 'left', 800, 2);
  [4, 6].forEach((n, i) => button('ends' + n, x + 30 + i * 78, y + 218, 68, 32, n + ' ENDS', {
    size: 13, active: S.endsTotal === n, fill: S.endsTotal === n ? VOLT : undefined,
    color: S.endsTotal === n ? '#101a00' : INK, stroke: S.endsTotal === n ? VOLT : LINE,
  }));
  text('PULSE SKIP — ROOKIE / CLUB / SKIP', x + 30, y + 266, 11, MUTED, 'left', 800, 2);
  ['ROOKIE', 'CLUB', 'SKIP'].forEach((d, i) => button('diff' + d, x + 30 + i * 108, y + 278, 100, 32, d, {
    size: 12.5, active: S.difficulty === d, fill: S.difficulty === d ? PULSE : undefined,
    color: S.difficulty === d ? '#1c0210' : INK, stroke: S.difficulty === d ? PULSE : LINE,
  }));
  button('play', x + 30, y + h - 58, w - 60, 42, '▶  PLAY MATCH', {
    size: 18, fill: VOLT, color: '#101a00', stroke: VOLT, r: 11,
  });
}
function drawSummaryCard() {
  const x = 96, y = 196, w = 430, h = 356;
  rr(x, y, w, h, 18); ctx.fillStyle = 'rgba(6,10,16,.9)'; ctx.fill();
  ctx.strokeStyle = LINE; ctx.lineWidth = 1.4; ctx.stroke();
  const r = S.summary;
  const head = S.mode === 'over'
    ? teamName(S.winner) + ' WINS ' + S.score.volt + '–' + S.score.pulse
    : !r.team ? 'BLANK END — NO SCORE'
    : teamName(r.team) + ' SCORES ' + r.points;
  text(head, x + 28, y + 44, 31, r && r.team === 'pulse' ? PULSE : VOLT, 'left', 900, 1);
  text(S.mode === 'over' ? 'Full-time on the neon sheet.' :
    'Hammer next end: ' + teamName(r.nextHammer) + (r.nextHammer === 'volt' ? ' (you)' : ' (AI)'),
    x + 28, y + 76, 14.5, MUTED, 'left', 600);
  // score table
  const tx = x + 28, ty = y + 104, colW = 52;
  text('END', tx, ty, 12, MUTED, 'left', 800, 1);
  S.endScores.forEach((e, i) => text(String(i + 1), tx + 76 + i * colW, ty, 13, MUTED, 'center', 800));
  text('TOT', tx + 76 + S.endScores.length * colW, ty, 12, MUTED, 'center', 800, 1);
  [['VOLT', 'volt', VOLT], ['PULSE', 'pulse', PULSE]].forEach(([lab, key, col], row) => {
    const ry = ty + 34 + row * 36;
    text(lab, tx, ry, 15, col, 'left', 900, 1);
    S.endScores.forEach((e, i) => {
      text(String(e[key]), tx + 76 + i * colW, ry, 17, e[key] ? INK : '#54657c', 'center', 800);
      if (e.hammer === key) text('⚒', tx + 76 + i * colW + 15, ry - 9, 11, col, 'center', 800);
    });
    text(String(S.score[key]), tx + 76 + S.endScores.length * colW, ry, 19, col, 'center', 900);
  });
  text('⚒ = hammer that end · only the closest team scores', x + 28, ty + 118, 12, MUTED, 'left', 600);
  text('White ring = counting stone in the house.', x + 28, ty + 142, 12.5, INK, 'left', 600);
  if (S.mode !== 'over') text('Next: END ' + (S.end + 1) + ' of ' + S.endsTotal + ' — ' +
    (r.nextHammer === 'volt' ? 'you throw last.' : 'PULSE throws last.'), x + 28, ty + 166, 12.5, MUTED, 'left', 600);
  button('action2', x + 28, y + h - 58, w - 56, 42,
    S.mode === 'over' ? '↻  REMATCH' : 'NEXT END ▸', {
      size: 17, fill: VOLT, color: '#101a00', stroke: VOLT, r: 11,
    });
}
function draw() {
  buttons = [];
  drawBackground();
  drawHud();
  drawSheet();
  drawTrailAndBrush();
  drawAim();
  for (const st of S.stones) if (st.live) drawStone(st);
  drawSweepers();
  for (const p of S.sparks) {
    ctx.beginPath(); ctx.arc(p.x, p.y, 2.2, 0, 7);
    ctx.fillStyle = p.color; ctx.globalAlpha = clamp(p.life * 3, 0, 1); ctx.fill(); ctx.globalAlpha = 1;
  }
  if (S.mode === 'menu') drawMenuCard();
  if (S.mode === 'summary' || S.mode === 'over') drawSummaryCard();
  drawBottomBar();
  if (S.bannerT > 0 && S.mode !== 'menu') {
    ctx.globalAlpha = clamp(S.bannerT, 0, 1);
    text(S.banner, 640, 178, 25, '#ffffff', 'center', 900, 2);
    ctx.globalAlpha = 1;
  }
  if (S.paused) {
    ctx.fillStyle = 'rgba(3,5,9,.72)'; ctx.fillRect(0, 0, W, H);
    text('PAUSED', 640, 330, 54, INK, 'center', 900, 6);
    text('P / Esc to resume · R reset match · M mute', 640, 382, 16, MUTED, 'center', 600);
  }
}

// ---------- update ----------
function update(dt) {
  S.time += dt;
  if (S.bannerT > 0) S.bannerT -= dt;
  for (const t of S.trail) t.life -= dt * .05;
  for (const b of S.brush) b.life -= dt * .16;
  S.brush = S.brush.filter(b => b.life > 0);
  S.sparks = S.sparks.filter(p => (p.life -= dt) > 0);
  for (const p of S.sparks) { p.x += p.vx * dt; p.y += p.vy * dt; }
  if (S.paused) return;
  if (S.mode === 'aim' && S.charging) {
    S.charge += S.chargeDir * dt * .62;
    if (S.charge >= 1) { S.charge = 1; S.chargeDir = -1; }
    if (S.charge <= 0) { S.charge = 0; S.chargeDir = 1; }
  }
  if (S.mode === 'aiThink') {
    S.aiTimer -= dt;
    if (S.aiTimer <= 0) {
      const p = S.aiPlan;
      S.lastShotLabel = p.label;
      S.banner = 'PULSE: ' + p.label; S.bannerT = 1.3;
      launch('pulse', p.aimY, p.speed, p.spin, CY);
    }
  }
  if (S.mode === 'slide') physics(dt);
  else if (slideGain) slideGain.gain.value = 0;
}

// ---------- input ----------
function canvasPos(ev) {
  const r = cv.getBoundingClientRect();
  return { x: (ev.clientX - r.left) / r.width * W, y: (ev.clientY - r.top) / r.height * H };
}
function pressAction() {
  audio();
  if (S.mode === 'menu') return newMatch();
  if (S.mode === 'summary') return nextEnd();
  if (S.mode === 'over') return newMatch();
  if (S.mode === 'aim' && !S.charging) { S.charging = true; S.charge = 0; S.chargeDir = 1; }
  else if (S.mode === 'slide') S.sweeping = true;
}
function releaseAction() {
  if (S.mode === 'aim' && S.charging) {
    S.charging = false;
    launch('volt', S.aimY, chargeSpeed(S.charge), S.spin, S.hackY);
  }
  S.sweeping = false;
}
function clickButton(id) {
  audio(); sfx.click();
  if (id === 'sfx') S.muted = !S.muted;
  else if (id === 'pause') S.paused = !S.paused;
  else if (id === 'reset') { S.mode = 'menu'; stageScene('opening'); S.status = 'SWEEPING HARD!'; }
  else if (id === 'play' || id === 'action' || id === 'action2') pressAction();
  else if (id.startsWith('ends')) S.endsTotal = parseInt(id.slice(4), 10);
  else if (id.startsWith('diff')) S.difficulty = id.slice(4);
  else if (id.startsWith('curl')) S.spin = parseInt(id.slice(4), 10);
}
cv.addEventListener('pointermove', ev => {
  const p = canvasPos(ev); S.mouse.x = p.x; S.mouse.y = p.y;
  if (S.mode === 'aim' && p.y > SHEET.y && p.y < SHEET.y + SHEET.h)
    S.aimY = clamp(p.y, CY - 185, CY + 185);
});
cv.addEventListener('pointerdown', ev => {
  const p = canvasPos(ev); S.mouse.x = p.x; S.mouse.y = p.y; S.mouse.down = true;
  const b = buttons.find(b => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
  if (b && b.id !== 'action') return clickButton(b.id);
  if (b && b.id === 'action' && S.mode !== 'aim' && S.mode !== 'slide') return clickButton('action');
  pressAction();
});
window.addEventListener('pointerup', () => { S.mouse.down = false; releaseAction(); });
cv.addEventListener('wheel', ev => {
  ev.preventDefault();
  if (S.mode === 'aim') S.spin = clamp(S.spin + (ev.deltaY > 0 ? 1 : -1), -2, 2);
}, { passive: false });
window.addEventListener('keydown', ev => {
  const k = ev.key.toLowerCase();
  if ([' ', 'arrowup', 'arrowdown'].includes(k)) ev.preventDefault();
  if (ev.repeat) return;
  if (k === 'p' || k === 'escape') S.paused = !S.paused;
  else if (k === 'm') { S.muted = !S.muted; }
  else if (k === 'r') { S.mode = 'menu'; stageScene('opening'); }
  else if (k === 'enter') pressAction();
  else if (k === ' ') pressAction();
  else if (S.mode === 'aim') {
    if (k === 'arrowup' || k === 'w') S.aimY = clamp(S.aimY - 7, CY - 185, CY + 185);
    if (k === 'arrowdown' || k === 's') S.aimY = clamp(S.aimY + 7, CY - 185, CY + 185);
    if (k === 'a') S.hackY = clamp(S.hackY - 9, CY - 46, CY + 46);
    if (k === 'd') S.hackY = clamp(S.hackY + 9, CY - 46, CY + 46);
    if (k === 'q') S.spin = clamp(S.spin - 1, -2, 2);
    if (k === 'e') S.spin = clamp(S.spin + 1, -2, 2);
  }
});
window.addEventListener('keyup', ev => { if (ev.key === ' ') releaseAction(); });

// ---------- boot ----------
stageScene(['opening', 'aiming', 'sweeping', 'summary'].includes(SHOT) ? SHOT : 'opening');
document.getElementById('stage').classList.add('ready');
let last = performance.now();
function frame(now) {
  const dt = clamp((now - last) / 1000, 0, .05); last = now;
  if (!SHOT) update(dt); else { S.time += dt; } // staged scenes hold still for the camera
  draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// Hooks for automated playtesting (same rules the player gets).
window.__NEON_HOUSE__ = { S, newMatch, nextEnd, launch, scoreEnd, planAiShot, predictPath, chargeSpeed, physics, stageScene, constants: { TEE_X, CY, HOG_X, BACK_X, R12, STONE_R } };
