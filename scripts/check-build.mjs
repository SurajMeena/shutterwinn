// Run only for source builds. The release ZIP already contains the UI.
const [major, minor] = process.versions.node.split('.').map(Number);
const download = 'Prebuilt app (no Node.js needed) — https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip';
if (major < 22 || (major === 22 && minor < 12)) {
  console.error('Building ShutterWinn requires Node.js 22.12 or newer.\n' + download);
  process.exit(1);
}

try {
  await import('vite');
} catch (error) {
  if (error.code !== 'ERR_MODULE_NOT_FOUND' && !error.message.includes('Cannot find native binding')) throw error;
  console.error(`The Vite build tools are incomplete for ${process.platform}/${process.arch}.`);
  console.error('Run npm ci --include=dev --include=optional and retry.\n' + download);
  process.exit(2);
}
