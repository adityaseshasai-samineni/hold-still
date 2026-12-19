# Hold Still

Take your own ID photo without seeing the screen.

If you are blind or have low vision, a passport-style photo usually means asking someone for help. Hold Still talks you into position, waits until your face is straight, your eyes are open, your expression is neutral and you have stopped talking, then takes the photo. It tells you in words how the photo turned out.

> **Status:** works with a real webcam and the live SmartSpectra 3.5.0 engine on Ubuntu Linux. Not yet tried by a blind or low-vision person, or on Windows or macOS.

## Run it

You need Node.js 20.12 or newer, a webcam, and a recent Firefox or Chrome.

```bash
npm install
npm run demo
```

`npm run demo` opens sample mode: a drawn person follows the spoken directions. No camera or key is needed. Open http://localhost:4173.

For the real camera, get a key from https://physiology.presagetech.com, then:

```bash
cp .env.example .env
npm start
```

Put your key in `.env` before starting. `npm run check` confirms the SDK loads and can see a camera.

## How it uses SmartSpectra

| Signal | What Hold Still does |
| --- | --- |
| Face landmarks | Finds how far, how high, how centred, how tilted and how turned your face is, and crops the photo |
| Blinking | A blink restarts the hold, and the best open-eyed shot of five is kept |
| Talking | Asks for a quiet moment and waits |
| Expression | Asks you to relax your face if you are smiling |
| Validation codes | Become spoken help: too dark, more than one person, face not forward |

Breathing is left out on purpose. Asking for it makes the engine wait until your chest is in view, which a close-up ID photo never shows.

While it works, a panel shows these signals live for a helper, or for anyone with some sight.

Readings can be wrong, so no check can trap you. After asking three times about your face or head position, Hold Still takes the photo and tells you what may be off.

Directions are always from your own point of view. Guide tones come from the side you should move toward.

Not everyone can hold a neutral face, open both eyes or keep their head level. Each of those checks can be switched off, and "open eyes" is judged against your own eyes, not a fixed number.

## Consent and data

- The camera turns on only after you agree, and off once the photo is taken.
- The photo stays in the browser page until you delete it, take another or close the page. Saving puts a copy in your downloads.
- Small frames go to the SDK in a process on the same computer, over a local connection that other websites cannot use. They are not written to disk.
- SDK telemetry is turned off (`enableTelemetry: false`). The SDK still contacts Presage to check the licence key.
- No AI service is used while the app runs.

Hold Still checks framing. It does not check official photo rules, and it makes no health claims.

## Tests

```bash
npm test
```

## Changing the voice

The app plays recordings from `public/voice`, so it sounds the same everywhere and needs no speech service. To change what it says, edit `public/lines.js`, then record again:

```bash
npm install --no-save kokoro-js@1.2.1
node scripts/record-voice.mjs
```

This downloads a voice model of about 90 MB the first time. Set `VOICE` to try another voice, such as `VOICE=bf_emma`.

## Credits

Voice: [Kokoro-82M](https://huggingface.co/hexgrad/Kokoro-82M), an open-source speech model (Apache 2.0).

Built with [Presage SmartSpectra](https://github.com/Presage-Security/SmartSpectra), which has its own licence. Hold Still's own code is MIT. Code was written with help from Claude Code.
