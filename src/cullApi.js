import { browserEndpoint, browserRequest, standalone } from './browserScan';

export const inExtension = globalThis.location?.protocol === 'chrome-extension:';
const server = inExtension && !standalone ? 'http://127.0.0.1:8766' : '';
export const cullEndpoint = (batch, suffix = '') => standalone ? browserEndpoint(batch, suffix) : `${server}/api/cull/${batch}${suffix}`;

export async function request(url, body) {
  if (standalone) return Response.json(await browserRequest(url, body));
  const endpoint = url.startsWith('/api/') ? server + url : url;
  const headers = { 'Content-Type': 'application/json' };
  if (body && 'aiKey' in body) {
    const { aiKey, ...payload } = body;
    body = payload;
    if (aiKey) headers['ShutterWinn-AI-Key'] = aiKey;
  }
  const response = await fetch(endpoint, body === undefined ? undefined : {
    method: 'POST', headers, body: JSON.stringify(body),
  }).catch((error) => {
    if (inExtension) throw new Error('Cannot reach ShutterWinn. Run bash start.sh in the ShutterWinn folder, then reload this tab.');
    throw error;
  });
  return requireSuccess(response);
}

async function requireSuccess(response) {
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw new Error(error || `ShutterWinn returned ${response.status}.`);
  }
  return response;
}

export async function json(url, body) {
  return (await request(url, body)).json();
}

export async function download(url, filename, body) {
  const objectUrl = URL.createObjectURL(await (await request(url, body)).blob());
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export const primary = (unit) => unit.files.find((file) => file.id === unit.primary);

const sizeNumber = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const sizeUnits = ['B', 'KB', 'MB', 'GB', 'TB'];

export function fileSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = sizeUnits.findIndex((_, index) => bytes < 1000 ** (index + 1));
  const index = units < 0 ? sizeUnits.length - 1 : units;
  return `${sizeNumber.format(bytes / 1000 ** index)} ${sizeUnits[index]}`;
}

export function openLibraryPort(extensionId) {
  if (!window.chrome?.runtime?.connect) {
    throw new Error('Open ShutterWinn in Chrome with the updated extension enabled.');
  }
  if (inExtension) return window.chrome.runtime.connect({ name: 'shutterwinn-library' });
  return window.chrome.runtime.connect(extensionId, { name: 'shutterwinn-library' });
}

export function libraryMessages(port, initial, handle, signal) {
  return new Promise((resolve, reject) => {
    const heartbeat = setInterval(() => send({ action: 'keepAlive' }), 15000);
    const handshake = setTimeout(() => finish(new Error('Reload the updated ShutterWinn extension in Chrome.')), 5000);
    let closed = false;

    function finish(error, message) {
      if (closed) return;
      closed = true;
      clearInterval(heartbeat);
      clearTimeout(handshake);
      signal?.removeEventListener('abort', cancel);
      port.disconnect();
      if (error) reject(error);
      else resolve(message);
    }

    function cancel() {
      finish(new Error('Google Photos operation cancelled.'));
    }

    function send(message) {
      if (closed) return;
      try { port.postMessage(message); }
      catch (error) { finish(error); }
    }

    port.onDisconnect.addListener(() => {
      if (closed) return;
      const detail = window.chrome.runtime.lastError?.message;
      finish(new Error(detail ? 'Reload the updated ShutterWinn extension in Chrome.' : 'The Google Photos extension disconnected.'));
    });
    port.onMessage.addListener(async (message) => {
      if (closed) return;
      clearTimeout(handshake);
      if (message.type === 'complete') finish(null, message);
      else if (message.type === 'error') finish(new Error(message.message));
      else {
        try { await handle(message, send); }
        catch (error) { finish(error); }
      }
    });
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    else send(initial);
  });
}

export async function uploadPickerImage(batch, item, parts, signal) {
  const body = new Blob(parts, { type: 'application/octet-stream' });
  const response = await requireSuccess(await fetch(cullEndpoint(batch, '/library-original'), {
    method: 'POST',
    headers: { 'ShutterWinn-Media': encodeURIComponent(JSON.stringify(item)) },
    body, signal,
  }));
  return response.json();
}

function localDayBounds(startDate, endDate) {
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  return {
    startMs: new Date(sy, sm - 1, sd, 0, 0, 0, 0).getTime(),
    endMs: new Date(ey, em - 1, ed, 23, 59, 59, 999).getTime(),
  };
}

async function runLibraryImport(created, initial, extensionId, { signal, onBatch, onProgress }) {
  const transfers = new Map();
  const issues = new Map();
  const controller = new AbortController();
  const importSignal = AbortSignal.any([signal, controller.signal]);
  let total = 0;
  let imported = 0;
  let skipped = 0;
  let stage;
  let batch;

  function recordIssue(reason, count = 1) {
    skipped += count;
    issues.set(reason, (issues.get(reason) || 0) + count);
  }

  function reportProgress(extra = {}) {
    onProgress({ total, imported, skipped, ...(stage && { stage }), ...extra });
  }

  try {
    batch = created.id;
    importSignal.throwIfAborted();
    await onBatch(batch);
    const port = openLibraryPort(extensionId);
    const scan = await libraryMessages(port, initial, async (message, send) => {
      if (message.type === 'pickerSelection') {
        total = message.keys.length;
        stage = 'download';
        await json(cullEndpoint(batch, '/library-selection'), { keys: message.keys });
        reportProgress();
        send({ action: 'pickerConfirmed' });
      } else if (message.type === 'scanListing') {
        stage = 'listing';
        reportProgress({ found: message.found, total: message.limit });
      } else if (message.type === 'scanMatched') {
        total = message.count;
        stage = 'download';
        reportProgress();
      } else if (message.type === 'pickerSkipped') {
        recordIssue(message.reason);
        reportProgress();
      } else if (message.type === 'pickerChunk') {
        const { key, offset } = message;
        if (offset === 0 && !transfers.has(key)) transfers.set(key, { size: 0, parts: [] });
        const transfer = transfers.get(key);
        const bytes = Uint8Array.from(atob(message.data), (value) => value.charCodeAt(0));
        if (!transfer || transfer.size !== offset || !bytes.length || transfer.size + bytes.length > 100 * 1024 * 1024) {
          throw new Error('The selected Google Photos image transfer was incomplete.');
        }
        transfer.parts.push(bytes);
        transfer.size += bytes.length;
      } else if (message.type === 'libraryItem') {
        const { item } = message;
        const transfer = transfers.get(item.mediaKey);
        if (!transfer || transfer.size !== item.size) {
          throw new Error('The selected Google Photos image transfer was incomplete.');
        }
        const received = await uploadPickerImage(batch, item, transfer.parts, importSignal);
        transfers.delete(item.mediaKey);
        if (received.skipped) recordIssue(received.skipped);
        else imported += 1;
        reportProgress();
        send({ action: 'uploaded', mediaKey: item.mediaKey });
      }
    }, importSignal);
    for (const [reason, count] of Object.entries(scan.issues || {})) recordIssue(reason, count);
    const summary = [...issues].map(([reason, count]) => `${reason} (${count})`).join(', ');
    if (!imported && summary) throw new Error(`No selected photos could be imported. ${summary}.`);
    await json(cullEndpoint(batch, '/library-finish'), {});
    return summary ? `Some selected items were skipped. ${summary}.` : '';
  } catch (failure) {
    controller.abort();
    if (batch) await json(cullEndpoint(batch, '/library-finish'), { cancel: true }).catch(() => {});
    throw failure;
  }
}

export async function startLibraryImport(options, extensionId, callbacks) {
  const { signal } = callbacks;
  signal.throwIfAborted();
  const scope = options.scope || 'select';
  const limit = 500;
  const payload = {
    rankOnly: options.rankOnly,
    similarity: options.similarity,
    aiReview: options.aiReview,
    aiModel: options.aiModel,
    aiProvider: options.aiProvider,
    aiKey: options.aiKey,
    scope,
    limit,
    ...(scope === 'year' && { year: options.year }),
    ...(scope === 'range' && { from: options.from, to: options.to }),
  };
  let initial;
  if (scope === 'select') {
    initial = { action: 'selectInPage', limit };
  } else if (scope === 'year') {
    const { startMs, endMs } = localDayBounds(`${options.year}-01-01`, `${options.year}-12-31`);
    initial = { action: 'scanLibrary', limit, fullSize: true, startMs, endMs };
  } else if (scope === 'range') {
    const { startMs, endMs } = localDayBounds(options.from, options.to);
    initial = { action: 'scanLibrary', limit, fullSize: true, startMs, endMs };
  } else {
    throw new Error('Select photos, a year or a date range.');
  }
  const created = await json('/api/cull/library', payload);
  return runLibraryImport(created, initial, extensionId, callbacks);
}

export async function startPickerImport(options, extensionId, callbacks) {
  callbacks.signal.throwIfAborted();
  const created = await json('/api/cull/library-picker', options);
  const initial = { action: 'scanPickerImages', url: created.url, session: created.session };
  return runLibraryImport(created, initial, extensionId, callbacks);
}

export function canRetryTrash(entry) {
  if (typeof entry === 'string') return /^Move (?:unconfirmed|status unknown)\b/.test(entry);
  return entry?.state === 'unconfirmed';
}

export function trashJournalLabel(entry) {
  return typeof entry === 'string' ? entry : entry?.label;
}

export function recordTrashProgress(journal, { key, state, reason }) {
  const label = reason || ({
    opening: 'Checking library ID',
    moved: 'Moved to Trash',
    unconfirmed: 'Move unconfirmed. Retry to check Google Photos Trash again.',
  })[state];
  if (state === 'skipped') delete journal[key];
  else {
    journal[key] = state === 'opening'
      ? { state: 'unconfirmed', label: 'Move status unknown. Retry to check Google Photos Trash.' }
      : { state, label };
  }
  return label;
}

// Standalone imports only full downloads. Never compare thumbnails as originals.
export async function recentPhotos(limit, signal, progress) {
  const files = [];
  const metadata = [];
  const parts = [];
  let size = 0;
  progress('Connecting to Google Photos…');
  const result = await libraryMessages(openLibraryPort(), {action:'scanLibrary', limit},
    (message, send) => {
      if (message.type === 'pickerChunk') {
        if (message.offset !== size) throw new Error('Incomplete photo download.');
        const bytes = Uint8Array.from(atob(message.data), ch => ch.charCodeAt(0));
        parts.push(bytes);
        size += bytes.length;
      } else if (message.type === 'libraryItem') {
        const {mediaKey, account, name, date, size: expected} = message.item;
        if (!size || size !== expected) throw new Error('Incomplete photo download.');
        files.push(new File(parts, name));
        metadata.push({mediaKey, account, name, date, fullSize:true});
        size = 0;
        parts.length = 0;
        progress(`Imported ${files.length} of ${limit} photos…`);
        send({action:'uploaded', mediaKey});
      }
    }, signal);
  if (!files.length || result.skipped) {
    throw new Error('Could not import the full selection. Check Google Photos access and try again.');
  }
  return { files, metadata, label: 'Google Photos' };
}
