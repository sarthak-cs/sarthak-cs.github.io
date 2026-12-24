"use strict";

const TARGET = {
  cardHalf: 11,
  ringStep: 1,
  innerTen: 0.5,
  blackRadius: 4,
};

const SIGHTS = {
  holdGap: 1.2,
  frontWidth: 4.35,
  notchWidth: 6.3,
  notchDepth: 4.3,
  rearWidth: 31,
};

const SWAY = {
  drift: { rmsX: 2.0, rmsY: 1.6, freq: 0.32, damping: 0.8 },
  tremor: { rmsX: 0.035, rmsY: 0.03, freq: 4, damping: 0.7 },
  error: { rmsX: 0.16, rmsY: 0.12, freq: 0.25, damping: 0.9 },
  limit: 2.6,
  errorLimit: 0.45,
  smoothing: 0.09,
  step: 1 / 240,
};

const POINT_OF_AIM = {
  visible: true,
  colour: "rgba(255, 59, 48, 0.85)",
  gap: 0.35,
  length: 1.1,
  width: 1,
};

const audio = new (window.AudioContext || window.webkitAudioContext)();
const volume = audio.createGain();
volume.gain.value = 0.5;
volume.connect(audio.destination);

let gunshotBuffer = null;
fetch("gunshot.mp3")
  .then((response) => {
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response.arrayBuffer();
  })
  .then((data) => audio.decodeAudioData(data))
  .then((buffer) => { gunshotBuffer = buffer; })
  .catch((error) => console.warn("Gunshot sound not loaded:", error));

function playGunshot() {
  if (!gunshotBuffer) return;
  audio.resume();
  const source = audio.createBufferSource();
  source.buffer = gunshotBuffer;
  source.connect(volume);
  source.start(0, 0.025);
}

let keepAwake = null;

function keepOutputAwake() {
  if (keepAwake) return;
  keepAwake = audio.createOscillator();
  const level = audio.createGain();
  level.gain.value = 0.001;
  keepAwake.frequency.value = 30;
  keepAwake.connect(level).connect(audio.destination);
  keepAwake.start();
}

const ROUND_SHOTS = 5;
const SHOT_SECONDS = 20;
const MM_PER_MRAD = 25;

const MARKER = { radius: 0.22, minRadius: 3.5 };
const PULSE_MS = 700;

const game = {
  state: "READY",
  stateTime: 0,
  fromLevel: 1,
  shots: [],
  deadline: null,
  timeLeft: SHOT_SECONDS,
};

const CYCLE = {
  RAISING: { seconds: 1.5, next: "DESCENDING" },
  DESCENDING: { seconds: 2.0, next: "SETTLING" },
  SETTLING: { seconds: 0.5, next: "SHOOTING" },
  LOWERING: { seconds: 2.0, next: "LOW_READY" },
  LOW_READY: { seconds: 0.4, next: "RAISING" },
};

const RAISE_ABOVE = 18;
const DESCENT_SWAY = 0.5;
const SWAY_BLEND = 0.7;
const HOLD_ABOVE = 2.5;
const SINK_BLEND = 0.6;
const TIMED_STATES = ["RAISING", "DESCENDING", "SETTLING", "SHOOTING"];
const LOW_READY_HEIGHT = 0.9;

const canvas = document.getElementById("range");
const screenCtx = canvas.getContext("2d");
let ctx = screenCtx;

const sceneLayer = document.createElement("canvas");
const frontLayer = document.createElement("canvas");
const rearLayer = document.createElement("canvas");

function getView() {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  return {
    width,
    height,
    cx: width / 2,
    cy: height * 0.42,
    unit: Math.min(width, height) / (width > height && height > 400 ? 60 : 42),
  };
}

function polygon(points, fill) {
  ctx.beginPath();
  points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
}

function circle(x, y, r) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
}

function verticalGradient(top, bottom, stops) {
  const g = ctx.createLinearGradient(0, top, 0, bottom);
  stops.forEach(([at, colour]) => g.addColorStop(at, colour));
  return g;
}

function drawRange({ width, height, cx, cy, unit }) {
  const horizon = cy + TARGET.cardHalf * unit * 1.25;

  ctx.fillStyle = verticalGradient(0, horizon, [[0, "#0b0d0f"], [1, "#252a2c"]]);
  ctx.fillRect(0, 0, width, horizon);

  ctx.fillStyle = verticalGradient(horizon, height, [[0, "#1b1e1f"], [1, "#08090a"]]);
  ctx.fillRect(0, horizon, width, height - horizon);

  ctx.strokeStyle = "rgba(255,255,255,0.06)";
  ctx.lineWidth = 1;
  [-1.3, -0.55, 0.55, 1.3].forEach((spread) => {
    ctx.beginPath();
    ctx.moveTo(cx + spread * width * 0.12, horizon);
    ctx.lineTo(cx + spread * width, height);
    ctx.stroke();
  });

  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 28 * unit);
  glow.addColorStop(0, "rgba(235,238,225,0.16)");
  glow.addColorStop(1, "rgba(235,238,225,0)");
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = "#101213";
  [-8, 7.4].forEach((x) => {
    ctx.fillRect(cx + x * unit, cy, 0.6 * unit, horizon - cy);
  });

  ctx.fillStyle = "rgba(181,230,85,0.45)";
  ctx.fillRect(cx - width * 0.07, horizon, width * 0.14, 2);
}

function drawTarget({ cx, cy, unit }) {
  const half = TARGET.cardHalf * unit;

  ctx.save();
  ctx.filter = `blur(${unit * 0.04}px)`;

  ctx.fillStyle = "#d9d6c9";
  ctx.fillRect(cx - half, cy - half, half * 2, half * 2);

  ctx.fillStyle = "#121314";
  circle(cx, cy, TARGET.blackRadius * unit);
  ctx.fill();

  ctx.lineWidth = Math.max(0.6, unit * 0.06);
  const radii = [TARGET.innerTen];
  for (let n = 1; n <= 10; n++) radii.push(n * TARGET.ringStep);

  radii.forEach((r) => {
    ctx.strokeStyle = r < TARGET.blackRadius ? "#b9b7ad" : "#3b3c39";
    circle(cx, cy, r * unit);
    ctx.stroke();
  });

  ctx.font = `600 ${unit * 0.55}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (let value = 1; value <= 9; value++) {
    const r = (10.5 - value) * TARGET.ringStep * unit;
    ctx.fillStyle = value >= 7 ? "#c9c7bd" : "#2c2d2b";
    [[r, 0], [-r, 0], [0, r], [0, -r]].forEach(([dx, dy]) => {
      ctx.fillText(value, cx + dx, cy + dy);
    });
  }

  ctx.restore();
}

function getSightTop({ cy, unit }) {
  return cy + (TARGET.blackRadius + SIGHTS.holdGap) * unit;
}

function drawFrontSight(view) {
  const { cx: x, unit } = view;
  const top = getSightTop(view);
  const half = (SIGHTS.frontWidth / 2) * unit;

  ctx.fillStyle = "#050607";
  ctx.fillRect(x - half, top, half * 2, 12 * unit);
}

function drawRearSight(view) {
  const { cx: x, unit, height } = view;
  const top = getSightTop(view);
  const notch = (SIGHTS.notchWidth / 2) * unit;
  const outer = (SIGHTS.rearWidth / 2) * unit;
  const floor = top + SIGHTS.notchDepth * unit;
  const base = top + 8.5 * unit;

  ctx.save();
  ctx.filter = `blur(${unit * 0.025}px)`;

  polygon(
    [
      [x - outer * 0.62, base - 1], [x + outer * 0.62, base - 1],
      [x + outer * 0.72, height + 24 * unit], [x - outer * 0.72, height + 24 * unit],
    ],
    verticalGradient(base, height, [[0, "#131619"], [1, "#070809"]])
  );

  const outline = [
    [x - outer, top + 0.8 * unit], [x - outer + 0.8 * unit, top],
    [x - notch, top], [x - notch, floor],
    [x + notch, floor], [x + notch, top],
    [x + outer - 0.8 * unit, top], [x + outer, top + 0.8 * unit],
    [x + outer, base], [x - outer, base],
  ];
  polygon(outline, verticalGradient(top, base, [[0, "#08090a"], [1, "#15181b"]]));

  ctx.strokeStyle = "rgba(210,220,215,0.16)";
  ctx.lineWidth = 1;
  ctx.stroke();

  ctx.restore();
}

function randomNormal() {
  return Math.sqrt(-2 * Math.log(1 - Math.random())) *
    Math.cos(2 * Math.PI * Math.random());
}

function createOscillator(rms, freq, damping) {
  const w = 2 * Math.PI * freq;
  const noise = rms * Math.sqrt(4 * damping * w ** 3);
  let position = 0;
  let velocity = 0;

  return function step(dt) {
    const pull = -w * w * position - 2 * damping * w * velocity;
    velocity += pull * dt + noise * Math.sqrt(dt) * randomNormal();
    position += velocity * dt;
    return position;
  };
}

function createAxis(rmsKey, settings, limit) {
  const parts = settings.map((p) =>
    createOscillator(p[rmsKey], p.freq, p.damping));
  let smoothed = 0;

  return function step(dt) {
    const total = parts.reduce((sum, part) => sum + part(dt), 0);
    const target = limit * Math.tanh(total / limit);
    smoothed += (target - smoothed) * (1 - Math.exp(-dt / SWAY.smoothing));
    return smoothed;
  };
}

const holdSettings = [SWAY.drift, SWAY.tremor];
const swayX = createAxis("rmsX", holdSettings, SWAY.limit);
const swayY = createAxis("rmsY", holdSettings, SWAY.limit);
const errorX = createAxis("rmsX", [SWAY.error], SWAY.errorLimit);
const errorY = createAxis("rmsY", [SWAY.error], SWAY.errorLimit);

const offset = { x: 0, y: 0 };
const alignment = { x: 0, y: 0 };

let pendingTime = 0;

function updateSway(elapsed) {
  pendingTime += elapsed;
  while (pendingTime >= SWAY.step) {
    offset.x = swayX(SWAY.step);
    offset.y = swayY(SWAY.step);
    alignment.x = errorX(SWAY.step);
    alignment.y = errorY(SWAY.step);
    pendingTime -= SWAY.step;
  }
}

function calculateShotScore(x, y, ringStep = TARGET.ringStep) {
  const distance = Math.hypot(x, y) / ringStep;
  const tiny = 1e-9;
  if (distance >= 10 - tiny) return 0;

  const tenths = 109 - Math.floor(distance * 10 + tiny);
  return Math.min(109, Math.max(0, tenths)) / 10;
}

function calculateRoundScore(shots) {
  return shots.reduce((sum, shot) => sum + Math.round(shot.score * 10), 0) / 10;
}

function toScreen(point, { cx, cy, unit }) {
  return { x: cx + point.x * unit, y: cy + point.y * unit };
}

function ease(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function getLevel() {
  const phase = CYCLE[game.state];
  const t = ease(phase ? Math.min(game.stateTime / phase.seconds, 1) : 0);

  switch (game.state) {
    case "READY":
    case "LOW_READY": return 1;
    case "RAISING": return 1 - 2 * t;
    case "DESCENDING": return t - 1;
    case "LOWERING": return game.fromLevel + (1 - game.fromLevel) * t;
    case "RESULTS": return game.fromLevel;
    default: return 0;
  }
}

function getSightPosition() {
  const drop = (view.height * LOW_READY_HEIGHT - getSightTop(view)) / view.unit;

  const level = getLevel();
  const lift = level * (level > 0 ? drop : RAISE_ABOVE);

  return { x: offset.x * swayScale, y: offset.y * swayScale + lift - aboveAim };
}

function updateCycle(elapsed) {
  const phase = CYCLE[game.state];
  if (!phase) return;

  game.stateTime += elapsed;
  if (game.stateTime >= phase.seconds) setState(phase.next);
}

let swayScale = 1;
let aboveAim = 0;

function updateSteadiness(elapsed) {
  const wanted = game.state === "DESCENDING" ? DESCENT_SWAY : 1;
  swayScale += (wanted - swayScale) * (1 - Math.exp(-elapsed / SWAY_BLEND));

  const lifting = game.state === "RAISING" || game.state === "DESCENDING";
  const height = lifting ? HOLD_ABOVE : 0;
  aboveAim += (height - aboveAim) * (1 - Math.exp(-elapsed / SINK_BLEND));
}

function getPointOfAim() {
  const sights = getSightPosition();
  return {
    x: sights.x + alignment.x * swayScale,
    y: sights.y + alignment.y * swayScale,
  };
}

function drawPointOfAim(view) {
  const { x, y } = toScreen(getPointOfAim(), view);
  const { unit } = view;
  const inner = POINT_OF_AIM.gap * unit;
  const outer = inner + POINT_OF_AIM.length * unit;

  ctx.beginPath();
  [[1, 0], [-1, 0], [0, 1], [0, -1]].forEach(([dx, dy]) => {
    ctx.moveTo(x + dx * inner, y + dy * inner);
    ctx.lineTo(x + dx * outer, y + dy * outer);
  });
  ctx.strokeStyle = POINT_OF_AIM.colour;
  ctx.lineWidth = POINT_OF_AIM.width;
  ctx.stroke();
}

function drawShots(view) {
  const radius = Math.max(MARKER.minRadius, MARKER.radius * view.unit);
  const fired = game.shots.filter((shot) => !shot.timeout);

  fired.forEach((shot) => {
    const { x, y } = toScreen(shot, view);
    circle(x, y, radius);
    ctx.fillStyle = "#b5e655";
    ctx.fill();
    ctx.strokeStyle = "#111";
    ctx.lineWidth = 1.5;
    ctx.stroke();

    const age = (performance.now() - shot.at) / PULSE_MS;
    if (age < 1) {
      circle(x, y, radius + 14 * age);
      ctx.strokeStyle = `rgba(181,230,85,${1 - age})`;
      ctx.lineWidth = 2;
      ctx.stroke();
    }
  });
}

function drawShotNotice({ cx, cy, unit }) {
  const shot = game.shots.at(-1);
  if (!shot || (game.state !== "LOWERING" && game.state !== "LOW_READY")) return;

  const text = shot.timeout
    ? `Shot ${shot.number}: TIMEOUT, 0.0`
    : `Shot ${shot.number} recorded: ${shot.score.toFixed(1)}`;
  const y = cy + TARGET.cardHalf * unit + 20;
  ctx.font = "600 15px system-ui, sans-serif";
  const width = ctx.measureText(text).width + 24;
  ctx.fillStyle = "rgba(13,15,17,0.9)";
  ctx.fillRect(cx - width / 2, y - 14, width, 28);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = shot.timeout ? "#ff5247" : "#b5e655";
  ctx.fillText(text, cx, y);
}

function drawTimerBar({ cx, cy, unit }) {
  if (game.state === "RESULTS") return;

  const full = TARGET.cardHalf * 2 * unit;
  const width = full * (game.timeLeft / SHOT_SECONDS);
  const height = 6;
  const y = Math.max(28, cy - TARGET.cardHalf * unit - 16);

  ctx.fillStyle = "rgba(255,255,255,0.14)";
  ctx.fillRect(cx - full / 2, y, full, height);

  ctx.fillStyle = game.timeLeft <= 5 ? "#ff5247"
    : game.timeLeft <= 10 ? "#f2b441" : "#b5e655";
  ctx.fillRect(cx - width / 2, y, width, height);
  ctx.font = `600 ${game.timeLeft <= 5 ? 20 : 16}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(`${(Math.ceil(game.timeLeft * 10) / 10).toFixed(1)}s`, cx, y - 5);
}

let view;
let ratio = 1;

function paintLayer(layer, extraHeight, draw) {
  layer.width = canvas.width;
  layer.height = canvas.height + Math.ceil(extraHeight * ratio);
  ctx = layer.getContext("2d");
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  draw.forEach((fn) => fn(view));
  ctx = screenCtx;
}

function drawLayer(layer, x = 0, y = 0) {
  ctx.drawImage(layer, x, y, layer.width / ratio, layer.height / ratio);
}

function render() {
  drawLayer(sceneLayer);
  drawTimerBar(view);
  drawShots(view);
  if (POINT_OF_AIM.visible) drawPointOfAim(view);
  const sights = getSightPosition();
  const front = getPointOfAim();
  drawLayer(frontLayer, front.x * view.unit, front.y * view.unit);
  drawLayer(rearLayer, sights.x * view.unit, sights.y * view.unit);
  drawShotNotice(view);

}

function resize() {
  ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(canvas.clientWidth * ratio);
  canvas.height = Math.round(canvas.clientHeight * ratio);
  screenCtx.setTransform(ratio, 0, 0, ratio, 0, 0);

  view = getView();
  paintLayer(sceneLayer, 0, [drawRange, drawTarget]);
  paintLayer(frontLayer, 0, [drawFrontSight]);
  paintLayer(rearLayer, 24 * view.unit, [drawRearSight]);
  render();
}

let lastTime = null;

function frame(time) {
  const elapsed = Math.min((time - (lastTime ?? time)) / 1000, 0.1);
  lastTime = time;
  if ((window.devicePixelRatio || 1) !== ratio) resize();

  updateSway(elapsed);
  checkDeadline();
  updateCycle(elapsed);
  updateSteadiness(elapsed);
  render();
  requestAnimationFrame(frame);
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) checkDeadline();
});

function checkDeadline() {
  if (game.deadline === null) return false;

  game.timeLeft = Math.max(0, (game.deadline - performance.now()) / 1000);
  if (game.timeLeft > 0) return false;

  finishShot({ x: null, y: null, score: 0, timeout: true });
  return true;
}

const ui = Object.fromEntries(
  ["start", "status", "shot-count", "score", "total", "average", "results",
    "shot-list", "play-again", "aim-toggle", "aim-state",
    "tutorial", "demo", "begin", "back", "help"]
    .map((id) => [id, document.getElementById(id)]));

const STATUS = {
  READY: "Press Start to begin",
  RESULTS: "Five shots registered",
  RAISING: "Raising into aiming position...",
  DESCENDING: "Let the sights settle...",
  SETTLING: "Let the sights settle...",
  SHOOTING: "Aim and click/tap to fire.",
  LOWERING: "Preparing for the next shot...",
  LOW_READY: "Preparing for the next shot...",
};

function describeShot({ x, y }) {
  const h = Math.round(x * MM_PER_MRAD);
  const v = Math.round(y * MM_PER_MRAD);
  return `${Math.abs(h)} mm ${h < 0 ? "left" : "right"}, ` +
    `${Math.abs(v)} mm ${v > 0 ? "low" : "high"}`;
}

function updateUI() {
  ui["shot-count"].textContent = `${game.shots.length}/${ROUND_SHOTS}`;
  const timedOut = game.shots.at(-1)?.timeout &&
    (game.state === "LOWERING" || game.state === "LOW_READY");
  ui.status.textContent = timedOut
    ? "Time expired. Preparing for the next shot..."
    : STATUS[game.state];
  const betweenRounds = game.state === "READY" || game.state === "RESULTS";
  ui.status.hidden = betweenRounds;
  ui.help.hidden = !betweenRounds;

  const total = calculateRoundScore(game.shots);
  ui.score.textContent = ui.total.textContent = total.toFixed(1);
  ui.average.textContent = (total / (game.shots.length || 1)).toFixed(2);
  ui.start.hidden = game.state !== "READY";
  ui.results.hidden = game.state !== "RESULTS";
  ui["shot-list"].replaceChildren(...game.shots.map((shot) => {
    const item = document.createElement("li");
    const score = document.createElement("strong");
    const detail = document.createElement("span");
    score.textContent = shot.score.toFixed(1);
    detail.textContent = shot.timeout ? "TIMEOUT" : describeShot(shot);
    item.className = shot.timeout ? "timeout" : "";
    item.append(`Shot ${shot.number}`, score, detail);
    return item;
  }));
}

function setState(state) {
  game.fromLevel = getLevel();
  game.state = state;
  game.stateTime = 0;

  if (state === "RAISING") {
    game.deadline = performance.now() + SHOT_SECONDS * 1000;
    game.timeLeft = SHOT_SECONDS;
  }
  updateUI();
}

function finishShot(outcome) {
  if (!TIMED_STATES.includes(game.state) || game.deadline === null) return;

  game.deadline = null;
  game.shots.push({ number: game.shots.length + 1, at: performance.now(), ...outcome });
  setState(game.shots.length === ROUND_SHOTS ? "RESULTS" : "LOWERING");
  render();

  if (game.state === "RESULTS") ui["play-again"].focus({ preventScroll: true });
}

function fireShot(event) {
  if (!TIMED_STATES.includes(game.state) || !event.isPrimary || event.button !== 0) return;
  event.preventDefault();
  if (checkDeadline()) return;

  const { x, y } = getPointOfAim();
  playGunshot();
  finishShot({ x, y, score: calculateShotScore(x, y), timeout: false });
}

function startRound() {
  if (game.state !== "READY") return;

  audio.resume();
  keepOutputAwake();

  setState("RAISING");
}

function resetRound() {
  game.shots = [];
  game.deadline = null;
  game.timeLeft = SHOT_SECONDS;
  setState("READY");
  render();
  ui.start.focus({ preventScroll: true });
}

function showTutorial(open) {
  ui.tutorial.classList.toggle("closed", !open);
  document.querySelectorAll("#range, .hud, #start, #results")
    .forEach((element) => { element.inert = open; });
  if (open) ui.demo.play().catch(() => { });
  else ui.demo.pause();
}

ui.help.addEventListener("click", () => {
  ui.back.hidden = false;
  ui.tutorial.scrollTop = 0;
  showTutorial(true);
  ui.back.focus({ preventScroll: true });
});
ui.back.addEventListener("click", () => {
  showTutorial(false);
  ui.help.focus({ preventScroll: true });
});
ui.begin.addEventListener("click", () => {
  showTutorial(false);
  if (game.state === "RESULTS") resetRound();
  startRound();
});

canvas.addEventListener("pointerdown", fireShot);
ui.start.addEventListener("click", startRound);
ui["play-again"].addEventListener("click", resetRound);

ui["aim-toggle"].addEventListener("click", () => {
  POINT_OF_AIM.visible = !POINT_OF_AIM.visible;
  ui["aim-toggle"].setAttribute("aria-pressed", POINT_OF_AIM.visible);
  ui["aim-state"].textContent = POINT_OF_AIM.visible ? "On" : "Off";
  render();
});

window.addEventListener("resize", resize);
resize();
updateUI();
showTutorial(true);
requestAnimationFrame(frame);
