// SAMPLE MODE: a drawn, pretend sitter for trying the app with no camera and
// no API key. It feeds the same coach as the real thing and is always labelled.

export function meshFor(pose, frame) {
  const ar = frame.width / frame.height;
  const { x, y, size, roll = 0, yaw = 0, eyes = 1, mouth = 0 } = pose;
  const a = (roll * Math.PI) / 180;
  const at = (u, v) => ({ // u, v in head units around the face centre
    x: x + ((u * Math.cos(a) - v * Math.sin(a)) * size) / ar,
    y: y + (u * Math.sin(a) + v * Math.cos(a)) * size,
  });
  const pts = Array.from({ length: 478 }, () => at(0, 0));
  const set = (i, u, v) => { pts[i] = at(u, v); };
  set(10, 0, -0.36); set(152, 0, 0.46);
  set(234, -0.3, 0.02); set(454, 0.3, 0.02);
  set(1, yaw * 0.3, 0.12);
  const lid = 0.02 * eyes;
  set(33, -0.2, -0.06); set(133, -0.08, -0.06); set(159, -0.14, -0.06 - lid); set(145, -0.14, -0.06 + lid);
  set(263, 0.2, -0.06); set(362, 0.08, -0.06); set(386, 0.14, -0.06 - lid); set(374, 0.14, -0.06 + lid);
  set(61, -0.1, 0.28); set(291, 0.1, 0.28); set(13, 0, 0.28 - mouth * 0.04); set(14, 0, 0.28 + mouth * 0.04);
  return pts;
}

export function createSitter() {
  const pose = { x: 0.71, y: 0.46, size: 0.34, roll: 10, yaw: 0, eyes: 1, mouth: 0 };
  let smile = 1;
  let talkUntil = 0;
  let obeyAt = null;
  let order = null;
  // People stop once they are straight, so the sample person does too.
  const move = {
    closer: () => { pose.size += 0.004; }, back: () => { pose.size -= 0.004; },
    right: () => { pose.x = Math.max(0.5, pose.x - 0.004); }, left: () => { pose.x = Math.min(0.5, pose.x + 0.004); },
    lower: () => { pose.y += 0.003; }, higher: () => { pose.y -= 0.003; },
    tiltRight: () => { pose.roll = Math.max(0, pose.roll - 0.3); }, tiltLeft: () => { pose.roll = Math.min(0, pose.roll + 0.3); },
    neutral: () => { smile = Math.max(0, smile - 0.04); },
  };
  return {
    pose, get smile() { return smile; },
    hear(key, now) { if (key !== order) { order = key; obeyAt = now + 900; } },
    tick(now, frame) {
      if (order && now > obeyAt) move[order]?.();
      const blinking = now % 4200 < 140;
      pose.eyes = blinking ? 0.1 : 1;
      if (order === 'neutral' && smile < 0.1 && !talkUntil) talkUntil = now + 1600;
      const talking = now < talkUntil;
      pose.mouth = talking ? 0.5 + 0.5 * Math.sin(now / 70) : 0;
      return {
        landmarks: meshFor(pose, frame), blinking, talking,
        expression: smile > 0.3 ? { type: 'HAPPY', confidence: 85 } : { type: 'NEUTRAL', confidence: 80 },
        validation: 0,
      };
    },
    draw(ctx, w, h) {
      ctx.fillStyle = '#cfd6d8'; ctx.fillRect(0, 0, w, h);
      const s = pose.size * h;
      ctx.save();
      ctx.translate(pose.x * w, pose.y * h);
      ctx.fillStyle = '#2f5d62'; ctx.beginPath(); ctx.ellipse(0, s * 1.05, s * 0.75, s * 0.5, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#a56f4c'; ctx.fillRect(-s * 0.13, s * 0.35, s * 0.26, s * 0.3);
      ctx.rotate((pose.roll * Math.PI) / 180);
      ctx.fillStyle = '#2b1d16'; ctx.beginPath(); ctx.ellipse(0, -s * 0.12, s * 0.37, s * 0.43, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#b87f59'; ctx.beginPath(); ctx.ellipse(0, s * 0.05, s * 0.3, s * 0.41, 0, 0, 7); ctx.fill();
      ctx.fillStyle = '#1b1310';
      for (const e of [-0.14, 0.14]) { ctx.beginPath(); ctx.ellipse(e * s, -0.06 * s, 0.035 * s, Math.max(1, 0.028 * s * pose.eyes), 0, 0, 7); ctx.fill(); }
      ctx.strokeStyle = '#5d2f25'; ctx.lineWidth = Math.max(2, s * 0.018); ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(-0.1 * s, 0.28 * s);
      ctx.quadraticCurveTo(0, (0.28 + smile * 0.1 + pose.mouth * 0.06) * s, 0.1 * s, 0.28 * s); ctx.stroke();
      ctx.restore();
    },
  };
}
