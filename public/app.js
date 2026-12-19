import { createCoach, LIMITS, PRESETS, cropFor, bestShot, describeBackground, describeSignals, tone, eyesClosed } from './coach.js';
import { measureFace } from './face.js';
import { createSitter } from './sample.js';
import { LINES } from './lines.js';

const $ = (id) => document.getElementById(id);
const FEED = { width: 640, height: 480 };
const WARM_UP_MS = 12_000;
const views = ['welcome', 'session', 'result'];
const show = (id) => { views.forEach((v) => { $(v).hidden = v !== id; }); window.scrollTo(0, 0); };

const config = await fetch('/config').then((r) => r.json()).catch(() => ({ hasKey: false }));
if (!config.hasKey) { $('begin').disabled = true; $('keyNote').hidden = false; }

let run = null; // everything belonging to the current session
let photo = null; // { blob, url }
let stopping = Promise.resolve(); // so a late stop can never end the next session
let settings = null;
const debug = new URLSearchParams(location.search).has('debug');

// ---------- voice ----------
// Lines are recordings, so they sound the same on every computer. If one will
// not play, the browser's own voice takes over.
const clips = new Map();
const turn = {}; // which version of each line comes next
let playing = null; // { stop() }
let lastSaid = [];

function load(file) {
  if (!clips.has(file)) {
    clips.set(file, fetch(`voice/${file}.wav`)
      .then((r) => { if (!r.ok) throw new Error(file); return r.arrayBuffer(); })
      .then((b) => audio.decodeAudioData(b)));
  }
  return clips.get(file);
}

// Pick the next version of each line. Returns [{ file, text }].
function choose(ids) {
  return [ids].flat().map((id) => {
    const i = (turn[id] = ((turn[id] ?? -1) + 1) % LINES[id].length);
    return { file: `${id}-${i}`, text: LINES[id][i] };
  });
}

function hush() { playing?.stop(); playing = null; if ('speechSynthesis' in window) speechSynthesis.cancel(); }

async function speak(parts) {
  hush();
  lastSaid = parts;
  const text = parts.map((p) => p.text).join(' ');
  if (settings?.voice === 'reader') {
    $('live').textContent = '';
    setTimeout(() => { $('live').textContent = text; }, 30);
    return;
  }
  let source = null;
  const me = { stopped: false, stop() { me.stopped = true; try { source?.stop(); } catch { /* not started */ } } };
  playing = me;
  try {
    audio ??= new AudioContext();
    for (const p of parts) load(p.file).catch(() => {}); // fetch ahead, no gaps
    for (const p of parts) {
      const buffer = await load(p.file);
      if (me.stopped) return;
      await new Promise((done) => {
        source = new AudioBufferSourceNode(audio, { buffer });
        source.onended = done;
        source.connect(audio.destination);
        source.start();
      });
      if (me.stopped) return;
    }
  } catch {
    if (!me.stopped && 'speechSynthesis' in window) speechSynthesis.speak(Object.assign(new SpeechSynthesisUtterance(text), { lang: 'en' }));
  }
  if (playing === me) playing = null;
}
const say = (ids) => { const parts = choose(ids); speak(parts); return parts; };

// ---------- tones ----------
let audio = null;
function beep({ hz = 880, pan = 0, ms = 70, gain = 0.07 }) {
  if (!audio) return;
  if (playing) gain *= 0.4; // keep tones under the voice
  const o = audio.createOscillator();
  const g = audio.createGain();
  const p = audio.createStereoPanner();
  o.frequency.value = hz;
  p.pan.value = pan;
  const t = audio.currentTime;
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(gain, t + 0.01);
  g.gain.linearRampToValueAtTime(0, t + ms / 1000);
  o.connect(g).connect(p).connect(audio.destination);
  o.start(t);
  o.stop(t + ms / 1000 + 0.02);
}

// ---------- session ----------
function readSettings() {
  const f = new FormData($('setup'));
  const skip = new Set(f.getAll('skip'));
  if (skip.has('tilt')) { skip.add('tiltLeft'); skip.add('tiltRight'); }
  return { preset: PRESETS[f.get('preset')], voice: f.get('voice'), tones: f.has('tones'), skip, camera: f.get('camera') || null };
}

async function begin(sample, { switching = false } = {}) {
  settings = readSettings();
  $('startError').textContent = '';
  clearPhoto();
  // Must be created inside the click, or the browser keeps it silent.
  audio ??= new AudioContext();
  audio.resume();

  const me = {
    sample, stopped: false, shots: [], nextBeep: 0, shooting: false,
    coach: createCoach({ ignore: settings.skip }),
    signals: { face: null, faceAt: -Infinity, validation: 0, blinking: false, talking: false, expression: null, ready: sample },
  };
  run = me;
  $('sampleTag').hidden = !sample;
  $('video').hidden = sample;
  $('stage').hidden = !sample;
  $('session').classList.remove('good');
  for (const box of $('signals').children) { box.className = ''; box.lastElementChild.textContent = 'Waiting'; }
  $('hold').style.transform = 'scaleX(0)';
  // Show and say something at once. Opening a camera can take seconds.
  announce(sample ? 'sampleStart' : switching ? 'cameraSwitched' : 'cameraAsk');
  $('cameraName').textContent = '';
  $('switch').hidden = sample || cameras.length < 2;
  show('session');
  $('cancel').focus();
  try {
    if (sample) await openSample(me); else await openCamera(me);
  } catch (e) {
    if (me.stopped) return; // the person pressed Stop while it was opening
    end(me);
    problem(startProblem(e));
    return;
  }
  if (me.stopped) return;
  me.startedAt = performance.now();
  if (!sample) announce('cameraOn');
  requestAnimationFrame(() => loop(me));
}

// Say lines and show the last one large on screen.
function announce(ids) {
  $('instruction').textContent = say(ids).at(-1).text;
}

function problem(id) {
  home();
  $('startError').textContent = say(id)[0].text;
}

function startProblem(e) {
  if (e.name === 'NotAllowedError') return 'errBlocked';
  if (e.name === 'NotFoundError') return 'errNoCamera';
  if (e.name === 'OverconstrainedError') return 'errGone';
  if (e.name === 'NotReadableError') return 'errBusy';
  return 'errStart';
}

async function openSample(me) {
  me.frame = { width: 960, height: 720 };
  me.sitter = createSitter();
  me.source = $('stage');
  me.ctx = $('stage').getContext('2d');
}

// Browsers hide camera names until one has been allowed, so the list appears
// after the first use. Before that, the browser's own prompt does the choosing.
let cameras = [];
async function listCameras(current) {
  const all = await navigator.mediaDevices?.enumerateDevices().catch(() => []) ?? [];
  cameras = all.filter((d) => d.kind === 'videoinput' && d.deviceId && d.label);
  const want = current ?? $('camera').value;
  $('camera').replaceChildren(new Option('Let the browser choose', ''), ...cameras.map((d) => new Option(d.label, d.deviceId)));
  $('camera').value = cameras.some((d) => d.deviceId === want) ? want : '';
  $('cameraRow').hidden = cameras.length < 2;
  $('switch').hidden = cameras.length < 2 || Boolean(run?.sample);
}
navigator.mediaDevices?.addEventListener('devicechange', () => listCameras());
listCameras();

async function openCamera(me) {
  me.stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      ...(settings.camera ? { deviceId: { exact: settings.camera } } : {}),
      width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 },
    },
  });
  if (me.stopped) { me.stream.getTracks().forEach((t) => t.stop()); return; }
  const track = me.stream.getVideoTracks()[0];
  me.camera = track.getSettings().deviceId ?? null;
  $('cameraName').textContent = track.label ? `Camera: ${track.label}` : '';
  track.addEventListener('ended', () => { if (!me.stopped) { end(me); problem('errGone'); } });
  await listCameras(me.camera); // names are only known once the camera is allowed
  const video = $('video');
  video.srcObject = me.stream;
  await video.play();
  if (me.stopped) return;
  me.source = video;
  me.frame = { width: video.videoWidth, height: video.videoHeight };
  // Feed the engine a small copy with the same shape as the camera picture.
  me.feed = { width: FEED.width, height: Math.round((FEED.width * me.frame.height) / me.frame.width / 2) * 2 };

  me.events = new EventSource(`/events?t=${config.token}`);
  me.events.addEventListener('signals', (e) => take(me, JSON.parse(e.data)));
  me.events.addEventListener('validation', (e) => { me.signals.validation = JSON.parse(e.data).code; });
  me.events.addEventListener('problem', (e) => fail(me, JSON.parse(e.data)));
  await stopping;
  if (me.stopped) return;
  const r = await post('/start', JSON.stringify(me.feed));
  if (!r.ok) throw new Error('start failed');

  const small = new OffscreenCanvas(me.feed.width, me.feed.height).getContext('2d', { willReadFrequently: true });
  let inFlight = 0;
  // Send on a steady clock, not once per camera picture. Webcams slow down in
  // dim rooms, and the engine gives up below about 15 a second. Repeating a
  // picture is harmless here because we only read the face, never a pulse.
  me.feeder = setInterval(() => {
    if (me.stopped) return clearInterval(me.feeder);
    if (document.hidden) return; // browsers slow hidden pages down; pause instead
    if (inFlight > 3) return; // drop rather than fall behind
    const ts = Math.round((performance.timeOrigin + performance.now()) * 1000);
    small.drawImage(video, 0, 0, me.feed.width, me.feed.height);
    inFlight++;
    me.sent = (me.sent ?? 0) + 1;
    post(`/frame?ts=${ts}`, small.getImageData(0, 0, me.feed.width, me.feed.height).data.buffer)
      .catch(() => {}).finally(() => { inFlight--; });
  }, 1000 / 30);
}

const post = (url, body) => fetch(url, { method: 'POST', body, headers: { 'x-hold-still': config.token } });

function take(me, data, now = performance.now()) {
  const s = me.signals;
  if (data.landmarks) {
    s.face = measureFace(data.landmarks, me.feed ?? me.frame);
    s.faceAt = now;
  }
  for (const k of ['blinking', 'talking', 'expression']) if (k in data) s[k] = data[k];
  if ('blinking' in data) me.knowsBlinks = true;
  // Some faces never get an expression reading, so stop waiting after a while.
  s.ready = me.sample || (me.knowsBlinks && (s.expression !== null || now - me.startedAt > 10_000));
  if (debug) me.updates = (me.updates ?? 0) + 1;
}

function fail(me, { name }) {
  if (run !== me) return;
  end(me);
  problem({
    kAuthenticationFailed: 'errKey', kCreditExhausted: 'errCredit', kNetworkError: 'errNetwork',
    kMetricNotAuthorized: 'errMetric', kSustainedLowFrameRate: 'errSlow',
  }[name] ?? 'errStopped');
}

function loop(me) {
  if (me.stopped) return;
  const now = performance.now();
  if (me.sample) {
    const s = me.sitter.tick(now, me.frame);
    me.signals.validation = s.validation;
    take(me, { landmarks: s.landmarks, blinking: s.blinking, talking: s.talking, expression: s.expression }, now);
    me.sitter.draw(me.ctx, me.frame.width, me.frame.height);
  }
  // The engine needs a moment before its first reading. Saying "I can't see a
  // face" during that time would be wrong, so wait unless it reports a problem.
  const warming = !me.sample && me.signals.faceAt === -Infinity && !me.signals.validation && now - me.startedAt < WARM_UP_MS;
  if (warming) { requestAnimationFrame(() => loop(me)); return; }
  const step = me.coach.step(me.signals, now, { speaking: Boolean(playing) });
  if (step.say) {
    const line = step.say === 'neutral' && me.signals.expression?.type === 'HAPPY' ? 'smile' : step.say;
    announce(step.praise ? ['praise', line] : [line]);
    me.sitter?.hear(step.key, now);
  }
  $('session').classList.toggle('good', step.issue === null);
  $('hold').style.transform = `scaleX(${step.progress})`;
  placeFrame(me);
  showSignals(me, now);

  if (settings.tones && ['left', 'right'].includes(step.issue)) {
    const t = tone(me.signals.face);
    if (t && now > me.nextBeep) { beep(t); me.nextBeep = now + t.everyMs; }
  }
  if (debug) record(me, step, now);
  if (step.shoot && !me.shooting) burst(me);
  requestAnimationFrame(() => loop(me));
}

// Blinks are over in a tenth of a second, so keep each one on screen a while.
function showSignals(me, now) {
  if (me.signals.blinking) me.blinkUntil = now + 700;
  const words = describeSignals({ ...me.signals, blinking: now < (me.blinkUntil ?? 0) }, now);
  for (const box of $('signals').children) {
    const [text, good] = words[box.dataset.signal];
    if (box.lastElementChild.textContent !== text) box.lastElementChild.textContent = text;
    box.className = good === null ? '' : good ? 'ok' : 'wait';
  }
}

// With ?debug in the address, log one line of numbers a second. Numbers only,
// never pictures, so the limits in coach.js can be tuned from a real session.
const readings = [];
function record(me, step, now) {
  if (now < (me.nextRecord ?? 0)) return;
  me.nextRecord = now + 1000;
  const s = me.signals;
  const f = s.face;
  const n = (v) => (v == null ? '-' : v.toFixed(2));
  readings.push([
    step.key, `updates=${me.updates ?? 0}`, `age=${Math.round(now - s.faceAt)}ms`, `x=${n(f?.centerX)}`, `eyeY=${n(f?.eyeY)}`,
    `head=${n(f?.headHeight)}`, `roll=${n(f?.roll)}`, `yaw=${n(f?.yaw)}`, `eyes=${n(f?.eyeOpen)}`, `mouth=${n(f?.mouthOpen)}`,
    `${s.expression?.type ?? 'none'}:${Math.round(s.expression?.confidence ?? 0)}`, `talk=${s.talking}`, `blink=${s.blinking}`,
    `code=${s.validation}`, `sent=${me.sent ?? 0}`, `ready=${s.ready}`,
  ].join(' '));
  me.updates = 0;
  me.sent = 0;
  $('readings').value = readings.slice(-120).join('\n');
}

// Draw the crop guide. The preview is mirrored, and may be trimmed to 4:3.
function placeFrame(me) {
  const f = me.signals.face;
  if (!f) return;
  const c = cropFor(f, me.frame, settings.preset);
  const trim = (me.frame.width / me.frame.height) / (4 / 3);
  const x = (c.x - 0.5) * trim + 0.5;
  const w = c.w * trim;
  Object.assign($('frame').style, { left: `${(1 - x - w) * 100}%`, top: `${c.y * 100}%`, width: `${w * 100}%`, height: `${c.h * 100}%` });
}

async function burst(me) {
  me.shooting = true;
  beep({ hz: 1320, ms: 60 });
  for (let i = 0; i < 5 && !me.stopped; i++) {
    const canvas = new OffscreenCanvas(me.frame.width, me.frame.height);
    canvas.getContext('2d').drawImage(me.source, 0, 0);
    me.shots.push({ canvas, face: me.signals.face, signals: { ...me.signals } });
    await new Promise((r) => setTimeout(r, 90));
  }
  if (me.stopped) return;
  beep({ hz: 660, ms: 180, gain: 0.2 });
  const shot = me.shots[bestShot(me.shots)];
  end(me);
  if (!shot.face) return problem('errNoPhoto');
  await finish(shot, me);
}

function end(me) {
  if (!me || me.stopped) return;
  me.stopped = true;
  clearInterval(me.feeder);
  if (run === me) run = null;
  me.stream?.getTracks().forEach((t) => t.stop());
  $('video').srcObject = null;
  me.events?.close();
  if (!me.sample) stopping = post('/stop').catch(() => {});
}

// ---------- result ----------
async function finish(shot, me) {
  const p = settings.preset;
  const c = cropFor(shot.face, me.frame, p);
  const out = new OffscreenCanvas(...p.px);
  const ctx = out.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(shot.canvas, c.x * me.frame.width, c.y * me.frame.height, c.w * me.frame.width, c.h * me.frame.height, 0, 0, ...p.px);
  const blob = await out.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
  photo = { blob, url: URL.createObjectURL(blob) };
  $('photo').src = photo.url;

  const notes = []; // [line, is it a warning]
  const f = shot.face;
  const closed = eyesClosed(shot.signals);
  notes.push([closed ? 'eyesClosed' : 'eyesOpen', closed]);
  if (shot.signals.expression) {
    const neutral = shot.signals.expression.type === 'NEUTRAL';
    notes.push([neutral ? 'isNeutral' : 'notNeutral', !neutral]);
  }
  if (f.mouthOpen > LIMITS.mouthOpen) notes.push(['mouthOpen', true]);
  const straight = Math.abs(f.roll) < 6 && Math.abs(f.yaw) < 0.2;
  notes.push([straight ? 'straight' : 'notStraight', !straight]);
  if (!c.fits) notes.push(['cutOff', true]);
  if (c.h * me.frame.height < 400) notes.push(['lowRes', true]);
  for (const n of describeBackground(strip(ctx, p.px, 'left'), strip(ctx, p.px, 'right'))) notes.push([n, true]);

  $('report').replaceChildren(...notes.map(([id, warn]) => Object.assign(document.createElement('li'), { textContent: LINES[id][0], className: warn ? 'warn' : '' })));
  show('result');
  $('resultTitle').focus();
  say(['taken', ...notes.map(([id]) => id), 'saveHint']);
}

function strip(ctx, [w, h], side) {
  const sw = Math.round(w * 0.06); // thin, so hair at the sides is not counted
  const d = ctx.getImageData(side === 'left' ? 0 : w - sw, 0, sw, Math.round(h * 0.25)).data;
  let sum = 0; let sq = 0; let n = 0;
  for (let i = 0; i < d.length; i += 16) {
    const v = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];
    sum += v; sq += v * v; n++;
  }
  const mean = sum / n;
  return { mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
}

function clearPhoto() {
  if (photo) URL.revokeObjectURL(photo.url);
  photo = null;
  $('photo').removeAttribute('src');
}

function home(message) {
  $('sampleTag').hidden = true;
  show('welcome');
  $('title').focus();
  if (message) say(message);
}

// ---------- controls ----------
$('setup').addEventListener('submit', (e) => { e.preventDefault(); begin(false); });
$('sample').addEventListener('click', () => begin(true));
$('cancel').addEventListener('click', async () => { end(run); home('stopped'); });
$('switch').addEventListener('click', () => {
  if (!run || run.shooting || cameras.length < 2) return;
  const at = cameras.findIndex((d) => d.deviceId === run.camera);
  end(run);
  $('camera').value = cameras[(at + 1) % cameras.length].deviceId;
  begin(false, { switching: true });
});
$('now').addEventListener('click', () => { if (run && !run.shooting) burst(run); });
$('again').addEventListener('click', () => begin(!$('sampleTag').hidden));
$('discard').addEventListener('click', () => { clearPhoto(); home('deleted'); });
$('save').addEventListener('click', () => {
  const a = Object.assign(document.createElement('a'), { href: photo.url, download: 'id-photo.jpg' });
  a.click();
  say('saved');
});
document.addEventListener('keydown', async (e) => {
  if ($('session').hidden) return;
  if (e.key === 'Escape') { end(run); home('stopped'); }
  if (e.key.toLowerCase() === 'r' && lastSaid.length) speak(lastSaid);
});
if (debug) {
  $('debug').hidden = false;
  $('copyReadings').addEventListener('click', () => { $('readings').select(); navigator.clipboard.writeText($('readings').value); });
}
// Coming back to the page: forget old readings and let the engine warm up.
document.addEventListener('visibilitychange', () => {
  if (!run || run.sample) return;
  if (document.hidden) { hush(); return; }
  Object.assign(run.signals, { face: null, faceAt: -Infinity, validation: 0, blinking: false, talking: false, expression: null, ready: false });
  run.knowsBlinks = false;
  run.startedAt = performance.now();
});
window.addEventListener('pagehide', () => end(run));
