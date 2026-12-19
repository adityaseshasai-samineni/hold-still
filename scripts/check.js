// Quick check that the SDK loads and can see a camera. Does not turn it on.
const { SmartSpectraSDK } = await import('@smartspectra/node-sdk');
const cams = SmartSpectraSDK.availableCameras();
console.log(`SmartSpectra ${SmartSpectraSDK.version} loaded.`);
console.log(cams.length ? `Camera found: ${cams.map((c) => c.name ?? c.id).join(', ')}` : 'No camera found.');
