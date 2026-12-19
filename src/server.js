// Serves the page on this computer only, and passes small camera frames from
// the page to the SmartSpectra SDK. Frames are never written to disk.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const envFile = path.join(root, '.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const PORT = Number(process.env.PORT || 4173);
const KEY = (process.env.PRESAGE_API_KEY || '').trim();
const demoOnly = process.argv.includes('--demo');
const token = randomBytes(18).toString('hex');
const MAX_FRAME = 1280 * 720 * 4;
const MAX_PAUSE_US = 1_500_000;

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.wav': 'audio/wav' };
const FILES = new Set(['index.html', 'app.js', 'coach.js', 'face.js', 'sample.js', 'lines.js', 'style.css', 'icon.svg']);

// Decoded messages carry the expression as a number.
const EXPRESSIONS = ['UNSPECIFIED', 'ANGRY', 'CONTEMPT', 'DISGUST', 'FEAR', 'HAPPY', 'NEUTRAL', 'SAD', 'SURPRISE'];

let engine = null; // { sdk, width, height, lastTs }
let closing = Promise.resolve(); // the last engine shutting down
const listeners = new Set();
const send = (type, data) => {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of listeners) res.write(msg);
};

async function startEngine(width, height) {
  await stopEngine();
  const { SmartSpectraSDK, faceMetrics, decodeMetrics, FrameTransform, PixelFormat, SmartSpectraErrorCode } =
    await import('@smartspectra/node-sdk');
  const sdk = new SmartSpectraSDK({
    apiKey: KEY,
    // Face signals only. Adding breathing makes the engine hold back the face
    // points until the chest is in view, which a close-up ID photo never shows.
    requestedMetrics: [...faceMetrics],
    enableTelemetry: false,
  });
  const me = { sdk, width, height, lastTs: 0, format: PixelFormat.kRGBA };
  engine = me;
  const live = () => engine === me;

  sdk.on('validationStatus', (code, _ts, hint) => live() && send('validation', { code, hint }));
  sdk.on('processingStatus', (status) => live() && send('status', { status }));
  sdk.on('error', (code, message, retryable) => {
    const name = Object.keys(SmartSpectraErrorCode).find((k) => SmartSpectraErrorCode[k] === code) || String(code);
    console.error(`SmartSpectra error ${name}: ${message}`);
    if (!live()) return;
    send('problem', { name, retryable });
    if (!retryable) stopEngine(); // the engine will not accept more frames
  });
  sdk.on('metrics', (buf) => {
    if (!live()) return;
    const m = decodeMetrics(buf);
    const out = {};
    const lm = m.face?.landmarks?.at(-1);
    if (lm?.value?.length) out.landmarks = lm.value.map((p) => ({ x: p.x ?? 0, y: p.y ?? 0 }));
    // proto3 drops false values, so "missing detected" means false.
    if (m.face?.blinking?.length) out.blinking = m.face.blinking.some((b) => b.detected);
    if (m.face?.talking?.length) { const t = m.face.talking.at(-1); out.talking = Boolean(t.detected && t.stable); }
    const ex = m.face?.expression?.at(-1);
    if (ex?.scores?.length) {
      const top = ex.scores.reduce((a, b) => ((b.confidence ?? 0) > (a.confidence ?? 0) ? b : a));
      out.expression = { type: EXPRESSIONS[top.type] ?? String(top.type), confidence: ex.stable ? top.confidence ?? 0 : 0 };
    }
    if (Object.keys(out).length) send('signals', out);
  });
  sdk.useCustomInput(FrameTransform.kNone);
  sdk.start();
}

function stopEngine() {
  const old = engine;
  engine = null;
  if (old) {
    closing = closing.then(async () => {
      try { await old.sdk.stopAsync(); } catch { /* already stopped */ }
      try { await old.sdk.destroy(); } catch { /* already gone */ }
    });
  }
  return closing;
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else parts.push(c); });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

const reply = (res, code, body = '', type = 'application/json') => {
  res.writeHead(code, {
    'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; frame-ancestors 'none'",
  });
  res.end(body);
};

const server = http.createServer(async (req, res) => {
  try {
    // Only this computer, and only our own page, may talk to the camera bridge.
    const host = req.headers.host;
    if (host !== `127.0.0.1:${PORT}` && host !== `localhost:${PORT}`) return reply(res, 403);
    const url = new URL(req.url, `http://${host}`);

    if (req.method === 'GET' && url.pathname === '/config') {
      return reply(res, 200, JSON.stringify({ hasKey: Boolean(KEY) && !demoOnly, token: req.headers['sec-fetch-site'] === 'cross-site' ? null : token }));
    }
    if (req.method === 'GET' && url.pathname === '/events') {
      if (url.searchParams.get('t') !== token) return reply(res, 403);
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
      res.write(': hello\n\n');
      listeners.add(res);
      // If the page is closed, stop measuring.
      req.on('close', () => { listeners.delete(res); if (!listeners.size) stopEngine(); });
      return;
    }
    if (req.method === 'POST') {
      if (req.headers['x-hold-still'] !== token) return reply(res, 403);
      if (url.pathname === '/start') {
        if (!KEY || demoOnly) return reply(res, 409, JSON.stringify({ error: 'no-key' }));
        const { width, height } = JSON.parse((await readBody(req, 1000)).toString());
        if (!(width > 0 && height > 0 && width * height * 4 <= MAX_FRAME)) return reply(res, 400);
        await startEngine(width, height);
        return reply(res, 200, '{}');
      }
      if (url.pathname === '/frame') {
        const body = await readBody(req, MAX_FRAME);
        const e = engine;
        if (!e) return reply(res, 409);
        if (body.length !== e.width * e.height * 4) return reply(res, 400);
        const ts = Math.max(e.lastTs + 1, Math.round(Number(url.searchParams.get('ts'))) || 0);
        // After a pause of 2 seconds the engine refuses every later frame, so
        // begin again when the page comes back from the background.
        if (e.lastTs && ts - e.lastTs > MAX_PAUSE_US) {
          startEngine(e.width, e.height).catch((err) => { console.error(err.message); send('problem', { name: 'restart' }); });
          return reply(res, 409);
        }
        e.lastTs = ts;
        e.sdk.sendFrame(body, e.width, e.height, e.width * 4, e.format, ts);
        return reply(res, 204);
      }
      if (url.pathname === '/stop') { await stopEngine(); return reply(res, 200, '{}'); }
    }
    if (req.method === 'GET') {
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
      if (FILES.has(name) || /^voice\/[a-zA-Z]+-\d\.wav$/.test(name)) return reply(res, 200, await readFile(path.join(root, 'public', name)), TYPES[path.extname(name)]);
    }
    reply(res, 404);
  } catch (err) {
    console.error(err.message);
    if (!res.headersSent) reply(res, 500, JSON.stringify({ error: 'server' }));
  }
});

server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${PORT} is busy. Try: PORT=4200 npm start` : e.message);
  process.exit(1);
});
server.listen(PORT, '127.0.0.1', () => {
  console.log(`Hold Still is ready: http://localhost:${PORT}`);
  if (!KEY || demoOnly) console.log('Sample mode only. Add PRESAGE_API_KEY to .env to use the camera.');
});
const quit = async () => { await stopEngine(); process.exit(0); };
process.on('SIGINT', quit);
process.on('SIGTERM', quit);
