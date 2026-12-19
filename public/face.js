// Turns raw face landmarks into the few facts the coach needs.
// Coordinates follow the 478-point face mesh that SmartSpectra returns.
// Everything is in fractions of the frame, unmirrored: x grows to the image
// right, which is the sitter's own LEFT.

const P = {
  forehead: 10, chin: 152, nose: 1,
  sideR: 234, sideL: 454, // sitter's right and left cheek edges
  eyeR: [33, 133, 159, 145], // outer, inner, upper lid, lower lid
  eyeL: [263, 362, 386, 374],
  lipTop: 13, lipBottom: 14, mouthR: 61, mouthL: 291,
};

// The mesh stops near the hairline. This adds the rest of the head.
const CROWN_EXTRA = 0.22;

const dist = (a, b, ar) => Math.hypot((a.x - b.x) * ar, a.y - b.y);

export function measureFace(points, frame) {
  if (!points || points.length < 468) return null;
  const last = points[P.sideL];
  const inPixels = points.some((p) => p.x > 2 || p.y > 2);
  const n = (i) => inPixels
    ? { x: points[i].x / frame.width, y: points[i].y / frame.height }
    : { x: points[i].x, y: points[i].y };
  if (!last) return null;

  const ar = frame.width / frame.height;
  const forehead = n(P.forehead);
  const chin = n(P.chin);
  const nose = n(P.nose);
  const sideR = n(P.sideR);
  const sideL = n(P.sideL);
  const eye = ([outer, inner, up, low]) => ({
    mid: { x: (n(outer).x + n(inner).x) / 2, y: (n(outer).y + n(inner).y) / 2 },
    open: dist(n(up), n(low), ar) / Math.max(1e-6, dist(n(outer), n(inner), ar)),
  });
  const r = eye(P.eyeR);
  const l = eye(P.eyeL);

  const meshHeight = dist(forehead, chin, ar);
  if (meshHeight < 0.02) return null;
  const crownY = forehead.y - (chin.y - forehead.y) * CROWN_EXTRA;
  const toR = Math.abs(nose.x - sideR.x);
  const toL = Math.abs(sideL.x - nose.x);

  return {
    centerX: (sideR.x + sideL.x) / 2,
    eyeY: (r.mid.y + l.mid.y) / 2,
    crownY,
    chinY: chin.y,
    headHeight: chin.y - crownY,
    // Degrees. Positive: head tips toward the sitter's left shoulder.
    roll: (Math.atan2(l.mid.y - r.mid.y, (l.mid.x - r.mid.x) * ar) * 180) / Math.PI,
    // -1..1. Positive: face turned toward the sitter's left.
    yaw: (toR - toL) / Math.max(1e-6, toR + toL),
    eyeOpen: Math.min(r.open, l.open),
    mouthOpen: dist(n(P.lipTop), n(P.lipBottom), ar) / Math.max(1e-6, dist(n(P.mouthR), n(P.mouthL), ar)),
  };
}
