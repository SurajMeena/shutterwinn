// The standalone edition never sends files, settings, or decisions to localhost.
export const standalone = globalThis.location?.protocol === 'chrome-extension:' &&
  globalThis.chrome?.runtime?.getManifest().short_name === 'SW Offline';

let connection;
function database() {
  return connection ||= new Promise((resolve, reject) => {
    const request = indexedDB.open('photo-cull-local' /* retain existing offline reviews */, 1);
    request.onupgradeneeded = () => {
      for (const name of ['reviews', 'images', 'history']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function read(store, key) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const table = db.transaction(store).objectStore(store);
    const req = key ? table.get(key) : table.getAll();
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function write(stores, update) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, 'readwrite');
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || new Error('Could not save this batch.'));
    try { update(tx); } catch (error) { tx.abort(); reject(error); }
  });
}

const urls = new Map();
export function releaseImages() {
  for (const url of urls.values()) URL.revokeObjectURL(url);
  urls.clear();
}

export function browserEndpoint(id, suffix) {
  const image = suffix.match(/^\/(preview|detail)\/([a-f0-9]+)/);
  return image ? urls.get(id + suffix) : '/api/cull/' + id + suffix;
}

export async function forgetReview(id) {
  await write(['reviews', 'history', 'images'], tx => {
    for (const name of ['reviews', 'history', 'images']) tx.objectStore(name).delete(id);
  });
  releaseImages();
}

export async function browserRequest(url, body) {
  const [, , , id, action] = url.split('/');
  if (id === 'batches') return (await read('history')).sort((a,b) => b.created.localeCompare(a.created));
  if (id === 'similarity-settings') return {};
  if (action === 'decisions') {
    return navigator.locks.request('decisions-' + id, async () => {
      const review = await read('reviews', id);
      if (review?.decisions.version !== body.version) throw new Error('Review changed. Reload this tab.');
      review.decisions = { ...body, version: body.version + 1 };
      await write(['reviews'], tx => tx.objectStore('reviews').put(review, id));
      return review.decisions;
    });
  }
  const review = await read('reviews', id);
  if (!review) throw new Error('This batch is no longer stored in this browser.');
  if (action === 'export') {
    return review.manifest.units.map(({id,files}) => ({
      id, name: files[0].name, sha: files[0].sha,
      decision: review.decisions.choices[id] || 'undecided', note: review.decisions.notes[id] || '',
    }));
  }
  if (action) throw new Error('This action requires the desktop edition.');
  const images = await read('images', id);
  releaseImages();
  for (const {key, preview, detail} of images) {
    urls.set(id + '/preview/' + key, URL.createObjectURL(preview));
    urls.set(id + '/detail/' + key, URL.createObjectURL(detail));
  }
  return review;
}

export async function scanInBrowser({files, metadata, similarity, rankOnly, label}, signal, progress) {
  if (!files.length || files.length > 500) throw new Error('Choose 1–500 photos per batch.');
  signal.throwIfAborted();
  progress('Loading the offline photo engine…');
  const worker = new Worker(chrome.runtime.getURL('engine/worker.mjs'), { type: 'module' });
  const previews = [];
  try {
    const manifest = await new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      worker.onerror = event => reject(new Error(event.message || 'The scan stopped. Try a smaller batch.'));
      worker.onmessage = ({data}) => {
        if (data.error) reject(new Error(data.error));
        else if (data.stage) {
          const label = data.stage === 'compare' ? 'Comparing pairs' : 'Checking overlapping scenes';
          progress(`${label} · ${data.done} of ${data.total}`);
        }
        else if (data.manifest) resolve(data.manifest);
        else {
          previews[data.done-1] = data.preview;
          progress(data.done === data.total ? 'Comparing photos…' : `Checking photo ${data.done} of ${data.total}…`);
        }
      };
      worker.postMessage({files, metadata, similarity, rankOnly});
    });
    signal.throwIfAborted();
    if (metadata) {
      // Account and media identifiers are needed during matching only.
      for (const unit of manifest.units) for (const file of unit.files) delete file.cloud;
    }
    const id = crypto.randomUUID().replaceAll('-', '');
    const images = manifest.units.map(({files:[file]}) => ({
      key: file.id, preview: previews[file.index], detail: files[file.index],
    }));
    const decisions = { version: 0, choices: {}, counts: {}, notes: {}, defaultCount: 1 };
    const created = new Date().toISOString();
    progress('Saving review in this browser…');
    await write(['reviews','images','history'], tx => {
      tx.objectStore('reviews').add({status:'ready', manifest, decisions}, id);
      tx.objectStore('images').add(images, id);
      tx.objectStore('history').add({id, label, rankOnly, created, count:images.length}, id);
    });
    return id;
  } finally {
    worker.terminate();
  }
}
