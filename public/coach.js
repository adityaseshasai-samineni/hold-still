// The coach decides the ONE most useful thing to say next, and when to take
// the photo. It has no clock, camera or speech of its own, so it can be tested.

export const PRESETS = {
  mm35x45: { label: '35 × 45 mm (many countries)', ratio: 35 / 45, head: 0.74, eyeFromTop: 0.45, px: [827, 1063] },
  in2x2: { label: '2 × 2 inch (US style)', ratio: 1, head: 0.6, eyeFromTop: 0.4, px: [1200, 1200] },
};

// SmartSpectra ValidationCode values. "Chest not in view" (7) is left out on
// purpose: an ID photo is a close-up.
const V = { none: 1, many: 2, offCenter: 3, size: 4, dark: 5, bright: 6, lowFps: 11, motion: 12, tooClose: 13, tooFar: 14, tooHigh: 15, tooLow: 16, notForward: 17 };
// What to say when the engine has a complaint but gives us no face points.
const WITHOUT_POINTS = {
  [V.offCenter]: 'center', [V.size]: 'closer', [V.lowFps]: 'dark', [V.motion]: 'still', [V.tooClose]: 'back',
  [V.tooFar]: 'closer', [V.tooHigh]: 'lower', [V.tooLow]: 'higher', [V.notForward]: 'forward',
};

export const LIMITS = {
  centerX: 0.06, eyeYMin: 0.3, eyeYMax: 0.52,
  headMin: 0.42, headMax: 0.62,
  roll: 6, yaw: 0.2, mouthOpen: 0.12, eyeClosedRatio: 0.6,
  neutral: 45, persistMs: 450, holdMs: 1400, staleMs: 1200,
};

// Order matters: there is no point fixing a smile while the face is off frame.
export function findIssue(s, now, limits = LIMITS) {
  const fresh = s.face && now - s.faceAt < limits.staleMs;
  if (s.validation === V.many) return 'many';
  if (s.validation === V.dark) return 'dark';
  if (s.validation === V.bright) return 'bright';
  if (s.validation === V.none) return 'noFace';
  if (!fresh) return WITHOUT_POINTS[s.validation] ?? 'noFace';
  const f = s.face;
  if (f.headHeight < limits.headMin) return 'closer';
  if (f.headHeight > limits.headMax) return 'back';
  // Image right is the sitter's left, so drifting image-right means "go right".
  if (f.centerX > 0.5 + limits.centerX) return 'right';
  if (f.centerX < 0.5 - limits.centerX) return 'left';
  if (f.eyeY < limits.eyeYMin) return 'lower';
  if (f.eyeY > limits.eyeYMax) return 'higher';
  if (f.roll > limits.roll) return 'tiltRight';
  if (f.roll < -limits.roll) return 'tiltLeft';
  if (f.yaw > limits.yaw) return 'turnRight';
  if (f.yaw < -limits.yaw) return 'turnLeft';
  if (s.validation === V.notForward) return 'forward';
  if (s.talking) return 'talking';
  if (eyesClosed(s, limits)) return 'eyes';
  if (f.mouthOpen > limits.mouthOpen) return 'mouth';
  if (s.expression && s.expression.type !== 'NEUTRAL' && s.expression.confidence >= limits.neutral) return 'neutral';
  return null;
}

// "Open" is judged against this person's own eyes, never a fixed number,
// so narrow eyes or a droopy lid are not reported as closed.
export function eyesClosed(s, limits = LIMITS) {
  if (s.blinking) return true;
  if (!s.eyeBaseline || !s.face) return false;
  return s.face.eyeOpen < s.eyeBaseline * limits.eyeClosedRatio;
}

// How far off the sitter is for the thing we last asked about. Lets the coach
// stay quiet while they are already moving the right way.
function errorFor(key, f) {
  if (!f) return null;
  switch (key) {
    case 'closer': case 'back': return Math.abs(f.headHeight - 0.5);
    case 'left': case 'right': return Math.abs(f.centerX - 0.5);
    case 'lower': case 'higher': return Math.abs(f.eyeY - 0.41);
    case 'tiltLeft': case 'tiltRight': return Math.abs(f.roll) / 45;
    case 'turnLeft': case 'turnRight': return Math.abs(f.yaw);
    default: return null;
  }
}

// Wait longer each time the same line repeats, so it never nags.
const REPEAT_AFTER = [4500, 7000, 10000];
// Things the sitter did on purpose and deserves a "that's it" for.
const EARNED = new Set(['closer', 'back', 'left', 'right', 'lower', 'higher', 'tiltLeft', 'tiltRight', 'turnLeft', 'turnRight', 'forward', 'neutral', 'mouth']);

// Faces differ and the readings can be wrong, so after asking three times for
// one of these, take the photo anyway and mention it in the result instead.
const LET_GO = new Set(['neutral', 'mouth', 'eyes', 'talking', 'tiltLeft', 'tiltRight', 'turnLeft', 'turnRight', 'forward']);

export function createCoach({ limits = LIMITS, ignore = new Set() } = {}) {
  let issue; // confirmed
  let candidate; // seen, not yet trusted
  let candidateAt = 0;
  let goodSince = null;
  let spoken = { key: null, at: -Infinity, times: 0, error: null };
  const eyeSamples = [];
  const recent = [];
  const asked = {};

  return {
    skip(key) { ignore.add(key); },
    // speaking: is the voice still talking? The coach never talks over itself.
    // Returns { issue, key, say, praise, progress, shoot }; say is a line name.
    step(signals, now, { speaking = false } = {}) {
      const s = { ...signals };
      if (s.face && !s.blinking) {
        eyeSamples.push(s.face.eyeOpen);
        if (eyeSamples.length > 90) eyeSamples.shift();
      }
      if (eyeSamples.length >= 15) {
        const sorted = [...eyeSamples].sort((a, b) => a - b);
        s.eyeBaseline = sorted[Math.floor(sorted.length * 0.75)];
      }

      if (s.face && s.face !== recent.at(-1)) { recent.push(s.face); if (recent.length > 10) recent.shift(); }

      let seen = findIssue(s, now, limits);
      if (LET_GO.has(seen) && asked[seen] >= 3 && !speaking && now - spoken.at > 3500) ignore.add(seen);
      if (ignore.has(seen)) seen = null;
      if (seen !== candidate) { candidate = seen; candidateAt = now; }
      // Any problem stops the countdown at once; a new message waits a moment
      // so a single bad frame does not make the voice chatter.
      if (seen) goodSince = null;
      if (now - candidateAt >= limits.persistMs || issue === undefined) issue = candidate;

      const key = issue ?? 'hold';
      let say = null;
      let praise = false;
      const gap = now - spoken.at;
      const error = errorFor(key, s.face);
      if (speaking) {
        // wait for the sentence to finish
      } else if (key !== spoken.key) {
        if (gap > 1200) {
          say = key;
          praise = issue !== null && EARNED.has(spoken.key) && EARNED.has(key);
          spoken = { key, at: now, times: 1, error };
        }
      } else if (issue && gap > REPEAT_AFTER[Math.min(spoken.times, REPEAT_AFTER.length) - 1]) {
        const improving = error !== null && spoken.error !== null && error < spoken.error * 0.85;
        if (!improving) say = key;
        spoken = { key, at: now, times: spoken.times + (say ? 1 : 0), error };
      }

      if (say) asked[say] = (asked[say] ?? 0) + 1;

      let progress = 0;
      let shoot = false;
      if (!seen && issue === null) {
        goodSince ??= now;
        progress = Math.min(1, (now - goodSince) / limits.holdMs);
        // Let "hold still" finish, then wait for a steady head, but not for ever.
        // Blinks and expressions start a few seconds after the face is found.
        shoot = progress >= 1 && !speaking && !say && s.ready !== false && isSteady(recent);
        if (now - goodSince > limits.holdMs + 5000) shoot = true;
      }
      return { issue, key, say, praise, progress, shoot };
    },
  };
}

// Has the head stayed put over the last few readings?
export function isSteady(recent) {
  if (recent.length < 6) return false;
  const range = (k) => Math.max(...recent.map((f) => f[k])) - Math.min(...recent.map((f) => f[k]));
  return range('centerX') < 0.012 && range('eyeY') < 0.012;
}

// The same signals in words, for anyone watching the screen: a helper, or the
// person themselves if they have some sight. [text, is it fine for the photo]
export function describeSignals(s, now, limits = LIMITS) {
  const seen = Boolean(s.face) && now - s.faceAt < limits.staleMs;
  if (!seen) return { face: ['Not seen', false], expression: ['Waiting', null], blink: ['Waiting', null], talking: ['Waiting', null] };
  const e = s.expression;
  const sure = e && e.confidence >= limits.neutral;
  // Describes the face only. Guessing at feelings is not this app's business.
  const name = { HAPPY: 'Smiling', NEUTRAL: 'Neutral' }[e?.type] ?? 'Not neutral';
  return {
    face: ['In view', true],
    expression: !e ? ['Waiting', null] : sure ? [name, e.type === 'NEUTRAL'] : ['Unclear', null],
    blink: !s.ready && !s.blinking ? ['Waiting', null] : s.blinking ? ['Blink', false] : eyesClosed(s, limits) ? ['Closed', false] : ['Open', true],
    talking: !s.ready && !s.talking ? ['Waiting', null] : s.talking ? ['Talking', false] : ['Quiet', true],
  };
}

// Guidance tone: closer to centre means faster beeps, panned to the side the
// sitter should move toward.
export function tone(face) {
  if (!face) return null;
  const off = face.centerX - 0.5;
  const size = Math.min(1, Math.abs(off) / 0.35);
  return { pan: Math.max(-1, Math.min(1, off * 3)), everyMs: 180 + size * 820, hz: 880 - size * 440 };
}

// Where to cut the photo, in fractions of the frame.
export function cropFor(face, frame, preset) {
  const ar = frame.width / frame.height;
  const h = face.headHeight / preset.head;
  const w = (h * preset.ratio) / ar;
  const x = face.centerX - w / 2;
  const y = face.eyeY - h * preset.eyeFromTop;
  const fits = x >= 0 && y >= 0 && x + w <= 1 && y + h <= 1;
  const scale = Math.min(1, 1 / w, 1 / h);
  const W = w * scale;
  const H = h * scale;
  const clamp = (v, size) => Math.max(0, Math.min(1 - size, v));
  return { x: clamp(x, W), y: clamp(y, H), w: W, h: H, fits };
}

// Pick the best of a short burst.
export function bestShot(shots) {
  return shots.map((s, i) => ({ i, score: scoreShot(s) })).sort((a, b) => b.score - a.score)[0]?.i ?? 0;
}
export function scoreShot({ face, signals }) {
  if (!face) return -100;
  let v = 0;
  if (eyesClosed(signals)) v -= 50;
  if (signals.talking) v -= 20;
  v += face.eyeOpen * 20 - Math.abs(face.roll) - Math.abs(face.yaw) * 20 - face.mouthOpen * 20;
  if (signals.expression?.type === 'NEUTRAL') v += 5;
  return v;
}

// Name the background notes from two sample strips. Each strip: mean and spread 0-255.
export function describeBackground(left, right) {
  const notes = [];
  const busy = (s) => s.spread > 28;
  // left/right are image sides, so swap them for the sitter.
  if (busy(left) && busy(right)) notes.push('bgBusy');
  else if (busy(left)) notes.push('bgRight');
  else if (busy(right)) notes.push('bgLeft');
  if ((left.mean + right.mean) / 2 < 110) notes.push('bgDark');
  if (Math.abs(left.mean - right.mean) > 45) notes.push('bgUneven');
  return notes;
}
