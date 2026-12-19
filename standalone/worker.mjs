import { loadMatcher } from './sift.mjs';
import { loadPyodide } from './pyodide.mjs';

// Chromium and the desktop Pillow build use compatible JPEG decoders. The
// WebAssembly Pillow codec rounded colors differently on the reference batch.
async function decodeJpeg(py, bytes) {
  const bitmap = await createImageBitmap(new Blob([bytes], {type:'image/jpeg'}), {
    colorSpaceConversion: 'none', imageOrientation: 'from-image',
  });
  const {width, height} = bitmap;
  try {
    const canvas = new OffscreenCanvas(width, height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, width, height).data;
    py.FS.writeFile('pixels', new Uint8Array(pixels.buffer));
    py.globals.set('pixel_width', width);
    py.globals.set('pixel_height', height);
  } finally {
    bitmap.close();
  }
}

async function engine() {
  const matcher = loadMatcher().catch(() => null);
  const py = await loadPyodide({indexURL: new URL('.', import.meta.url).href});
  await py.loadPackage(['pillow', 'numpy', 'scipy', 'opencv-python']);
  for (const name of ['cull.py','keeper_rank.py','cull_cloud.py','cull_edge_review.py','imagehash.py','scan.py']) {
    py.FS.writeFile(name, await (await fetch(new URL(name, import.meta.url))).text());
  }
  py.globals.set('sift_match', await matcher);
  py.globals.set('report_step', (stage, done, total) => postMessage({stage, done, total}));
  py.runPython("exec(open('scan.py').read())");
  return py;
}

async function run({files, similarity, rankOnly, metadata = []}) {
  const py = await engine();
  for (const [i, file] of files.entries()) {
    py.globals.set('name', file.name);
    py.globals.set('index', i);
    py.globals.set("metadata", JSON.stringify(metadata[i] || null));
    const bytes = new Uint8Array(await file.arrayBuffer());
    py.FS.writeFile('input', bytes);
    if (bytes[0] === 255 && bytes[1] === 216) {
      try { await decodeJpeg(py, bytes); }
      catch { py.runPython("Path('pixels').unlink(missing_ok=True)"); }
    }
    py.runPython('inspect_one(index, name)');
    const key = py.runPython('records[-1]["id"] if records and records[-1]["index"] == index else None');
    const preview = key ? new Blob([py.FS.readFile('review/previews/' + key + '.jpg')], {type:'image/jpeg'}) : null;
    postMessage({done:i+1, total:files.length, preview});
  }
  py.globals.set('preset', similarity);
  py.globals.set('rank_only', rankOnly);
  const manifest = JSON.parse(py.runPython('finish(preset, rank_only)'));
  postMessage({manifest});
}
self.onmessage = ({data}) => run(data).catch(err => postMessage({error:String(err)}));
