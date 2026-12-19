import test from 'node:test';
import assert from 'node:assert/strict';
import { createCoach, findIssue, cropFor, PRESETS, bestShot, isSteady, describeBackground, describeSignals, tone } from '../public/coach.js';
import { measureFace } from '../public/face.js';
import { meshFor } from '../public/sample.js';
import { existsSync } from 'node:fs';
import { LINES } from '../public/lines.js';

const good = { centerX: 0.5, eyeY: 0.42, crownY: 0.2, chinY: 0.68, headHeight: 0.48, roll: 0, yaw: 0, eyeOpen: 0.3, mouthOpen: 0.02 };
const sig = (over = {}, face = {}) => ({ face: { ...good, ...face }, faceAt: 0, validation: 0, blinking: false, talking: false, expression: { type: 'NEUTRAL', confidence: 80 }, ...over });

test('directions are given from the sitter\'s point of view', () => {
  // Face on the image right = sitter is too far to their own left.
  assert.equal(findIssue(sig({}, { centerX: 0.7 }), 0), 'right');
  assert.equal(findIssue(sig({}, { centerX: 0.3 }), 0), 'left');
});

test('framing is fixed before expression', () => {
  assert.equal(findIssue(sig({ expression: { type: 'HAPPY', confidence: 95 } }, { headHeight: 0.2 }), 0), 'closer');
  assert.equal(findIssue(sig({ expression: { type: 'HAPPY', confidence: 95 } }), 0), 'neutral');
});

test('old landmarks are not trusted', () => {
  assert.equal(findIssue(sig(), 5000), 'noFace');
});

test('each signal blocks the photo', () => {
  assert.equal(findIssue(sig({ talking: true }), 0), 'talking');
  assert.equal(findIssue(sig({ blinking: true }), 0), 'eyes');
  assert.equal(findIssue(sig({}, { mouthOpen: 0.4 }), 0), 'mouth');
  assert.equal(findIssue(sig({}, { roll: 12 }), 0), 'tiltRight');
  assert.equal(findIssue(sig({}, { yaw: -0.4 }), 0), 'turnLeft');
  assert.equal(findIssue(sig({ validation: 5 }), 0), 'dark');
});

test('takes the photo only after holding still', () => {
  const c = createCoach();
  let shotAt = null;
  for (let t = 0; t <= 4000 && shotAt === null; t += 33) if (c.step(sig({ faceAt: t }), t).shoot) shotAt = t;
  assert.ok(shotAt >= 1400 && shotAt < 2200, `shot at ${shotAt}`);
});

test('a blink restarts the hold', () => {
  const c = createCoach();
  let shotAt = null;
  for (let t = 0; t <= 6000 && shotAt === null; t += 33) {
    const blink = t > 1000 && t < 1150;
    if (c.step(sig({ faceAt: t, blinking: blink }), t).shoot) shotAt = t;
  }
  assert.ok(shotAt >= 2500, `shot at ${shotAt}`);
});

test('the voice does not chatter when a signal flickers', () => {
  const c = createCoach();
  const said = [];
  for (let t = 0; t < 4000; t += 33) {
    const r = c.step(sig({ faceAt: t }, { centerX: Math.floor(t / 33) % 2 ? 0.57 : 0.5 }), t);
    if (r.say) said.push(r.say);
  }
  assert.ok(said.length <= 2, said.join(' / '));
});

test('someone with naturally narrow eyes is not told to open them', () => {
  const c = createCoach();
  let r;
  for (let t = 0; t < 1200; t += 33) r = c.step(sig({ faceAt: t }, { eyeOpen: 0.11 }), t);
  assert.equal(r.issue, null);
});

test('a skipped check stops blocking', () => {
  const c = createCoach();
  c.skip('neutral');
  let r;
  for (let t = 0; t < 900; t += 33) r = c.step(sig({ faceAt: t, expression: { type: 'SAD', confidence: 90 } }), t);
  assert.equal(r.issue, null);
});

test('crop has the right shape and stays inside the frame', () => {
  const frame = { width: 1280, height: 720 };
  for (const p of Object.values(PRESETS)) {
    const c = cropFor(good, frame, p);
    assert.ok(Math.abs((c.w * 1280) / (c.h * 720) - p.ratio) < 0.01);
    assert.ok(c.x >= 0 && c.y >= 0 && c.x + c.w <= 1.0001 && c.y + c.h <= 1.0001);
  }
});

test('burst picks the frame with open eyes', () => {
  const shots = [
    { face: good, signals: sig({ blinking: true }) },
    { face: good, signals: sig() },
    { face: { ...good, roll: 5 }, signals: sig() },
  ];
  assert.equal(bestShot(shots), 1);
});

test('a moving head delays the photo', () => {
  assert.equal(isSteady([]), false);
  assert.equal(isSteady(Array(8).fill(good)), true);
  assert.equal(isSteady(Array.from({ length: 8 }, (_, i) => ({ ...good, centerX: 0.48 + i * 0.005 }))), false);
});

test('seeing no chest is not treated as seeing no face', () => {
  assert.equal(findIssue(sig({ validation: 7 }), 0), null);
});

test('engine hints are used when there are no face points', () => {
  assert.equal(findIssue(sig({ face: null, validation: 14 }), 0), 'closer');
  assert.equal(findIssue(sig({ face: null, validation: 3 }), 0), 'center');
  assert.equal(findIssue(sig({ face: null, validation: 0 }), 0), 'noFace');
});

test('waits until blinks and expressions are being read', () => {
  const c = createCoach();
  for (let t = 0; t < 4000; t += 33) assert.equal(c.step(sig({ faceAt: t, ready: false }, {}), t).shoot, false);
});

test('background notes use the sitter\'s left and right', () => {
  const plain = { mean: 200, spread: 5 };
  assert.deepEqual(describeBackground(plain, plain), []);
  assert.deepEqual(describeBackground({ mean: 200, spread: 60 }, plain), ['bgRight']);
});

test('tone pans toward where the sitter should move', () => {
  // Sitter's right ear is the right speaker; face image-right means move right.
  assert.ok(tone({ centerX: 0.7 }).pan > 0);
  assert.ok(tone({ centerX: 0.7 }).everyMs > tone({ centerX: 0.52 }).everyMs);
});

test('landmarks are measured the same in pixels and fractions', () => {
  const frame = { width: 640, height: 480 };
  const pose = { x: 0.6, y: 0.45, size: 0.5, roll: 8, yaw: 0, eyes: 1, mouth: 0 };
  const pts = meshFor(pose, frame);
  const a = measureFace(pts, frame);
  const b = measureFace(pts.map((p) => ({ x: p.x * 640, y: p.y * 480 })), frame);
  assert.ok(Math.abs(a.centerX - b.centerX) < 1e-6);
  assert.ok(Math.abs(a.centerX - 0.6) < 0.03);
  assert.ok(Math.abs(a.roll - 8) < 1.5, `roll ${a.roll}`);
  assert.equal(measureFace([], frame), null);
});

test('the coach never talks over itself, or shoots while talking', () => {
  const c = createCoach();
  for (let t = 0; t < 4000; t += 33) {
    const r = c.step(sig({ faceAt: t }), t, { speaking: true });
    assert.equal(r.say, null);
    assert.equal(r.shoot, false);
  }
});

test('it stays quiet while the sitter is moving the right way', () => {
  const said = (move) => {
    const c = createCoach();
    let n = 0;
    for (let t = 0; t < 9000; t += 33) if (c.step(sig({ faceAt: t }, { centerX: 0.95 - (move ? t / 25000 : 0) }), t).say) n++;
    return n;
  };
  assert.equal(said(true), 1);
  assert.equal(said(false), 2);
});

test('praise comes only after something the sitter fixed', () => {
  const c = createCoach();
  c.step(sig({}, { headHeight: 0.2 }), 0);
  let r;
  for (let t = 1300; t < 3000 && !r?.say; t += 33) r = c.step(sig({ faceAt: t }, { centerX: 0.8 }), t);
  assert.equal(r.say, 'right');
  assert.equal(r.praise, true);
});

test('every line has a recording', () => {
  for (const [id, versions] of Object.entries(LINES)) {
    versions.forEach((_, i) => assert.ok(existsSync(new URL(`../public/voice/${id}-${i}.wav`, import.meta.url)), `${id}-${i}`));
  }
});

test('a misread face cannot block the photo for ever', () => {
  const c = createCoach();
  let shotAt = null;
  let asks = 0;
  for (let t = 0; t < 40000 && shotAt === null; t += 33) {
    const r = c.step(sig({ faceAt: t, expression: { type: 'SURPRISE', confidence: 90 } }, {}), t);
    if (r.say === 'neutral') asks++;
    if (r.shoot) shotAt = t;
  }
  assert.equal(asks, 3);
  assert.ok(shotAt && shotAt < 25000, `shot at ${shotAt}`);
});

test('the on-screen signals agree with what the coach does', () => {
  const words = (over, face) => Object.fromEntries(Object.entries(describeSignals({ ready: true, ...sig(over, face) }, 0)).map(([k, v]) => [k, v[0]]));
  assert.deepEqual(words(), { face: 'In view', expression: 'Neutral', blink: 'Open', talking: 'Quiet' });
  assert.equal(words({ expression: { type: 'HAPPY', confidence: 90 } }).expression, 'Smiling');
  assert.equal(words({ expression: { type: 'SAD', confidence: 90 } }).expression, 'Not neutral');
  assert.equal(words({ expression: { type: 'HAPPY', confidence: 20 } }).expression, 'Unclear');
  assert.equal(words({ blinking: true }).blink, 'Blink');
  assert.equal(words({ talking: true }).talking, 'Talking');
  assert.equal(describeSignals(sig(), 5000).face[0], 'Not seen');
});
