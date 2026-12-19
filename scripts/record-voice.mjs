// Records every line in public/lines.js with Kokoro, an open-source voice.
// Not needed to run the app. Setup: npm install --no-save kokoro-js@1.2.1
import { writeFile, mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { LINES } from '../public/lines.js';

const from = createRequire(`${process.env.KOKORO_DIR ?? process.cwd()}/package.json`);
const { KokoroTTS } = await import(pathToFileURL(from.resolve('kokoro-js')));
const only = process.argv[2];
const tts = await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX', { dtype: 'q8', device: 'cpu' });
const out = new URL('../public/voice/', import.meta.url);
await mkdir(out, { recursive: true });

// Trim the silence at each end and even out the loudness, so joined lines flow.
function tidy(x, rate) {
  const loud = (i) => Math.abs(x[i]) > 0.012;
  let a = 0; while (a < x.length && !loud(a)) a++;
  let b = x.length - 1; while (b > a && !loud(b)) b--;
  a = Math.max(0, a - rate * 0.03); b = Math.min(x.length, b + rate * 0.14);
  const y = x.slice(Math.floor(a), Math.floor(b));
  let sum = 0; let peak = 0;
  for (const v of y) { sum += v * v; peak = Math.max(peak, Math.abs(v)); }
  const gain = Math.min(0.1 / Math.sqrt(sum / y.length), 0.95 / peak);
  const fade = rate * 0.02;
  return y.map((v, i) => v * gain * Math.min(1, i / (rate * 0.004), (y.length - i) / fade));
}

function wav(x, rate) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  x.forEach((v, i) => b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2));
  return b;
}

let total = 0;
for (const [id, versions] of Object.entries(LINES)) {
  if (only && id !== only) continue;
  for (const [i, text] of versions.entries()) {
    const a = await tts.generate(text, { voice: process.env.VOICE ?? 'af_heart', speed: 1 });
    const x = tidy(a.audio, a.sampling_rate);
    const s = x.length / a.sampling_rate;
    total += s;
    await writeFile(new URL(`${id}-${i}.wav`, out), wav(x, a.sampling_rate));
    console.log(`${s.toFixed(1)}s  ${id}-${i}  ${text}`);
  }
}
console.log(`Total ${total.toFixed(0)} seconds`);
