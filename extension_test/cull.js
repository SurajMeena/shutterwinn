const SORTER_ORIGINS = new Set(["http://127.0.0.1:8765", "http://localhost:8765"]);
const LIBRARY_PORT = "shutterwinn-library";
const PHOTOS_ORIGIN = "https://photos.google.com";
const PHOTOS_PERMISSION = {origins: [PHOTOS_ORIGIN + "/*"]};
const SIGN_IN = "Sign in at photos.google.com in this Chrome profile, open your photo library, and retry.";
const SITE_ACCESS = "Chrome blocked Google Photos access. Open the ShutterWinn extension popup, choose Enable Google Photos access, and retry.";
const TAB_ACCESS = "Dia has granted Google Photos access, but the extension could not connect to this tab. Reload your Google Photos library and retry.";
let libraryBusy = false;

function libraryTabSlot({url}) {
  if (!url) return null;
  const {origin, pathname} = new URL(url);
  if (origin !== PHOTOS_ORIGIN) return null;
  if (pathname === "/") return "0";
  return pathname.match(/^\/u\/(\d{1,3})\/?$/)?.[1] ?? null;
}

function isLibraryTab(tab) {
  return libraryTabSlot(tab) !== null;
}

async function openLibraryTab() {
  const tabs = await chrome.tabs.query({url: PHOTOS_ORIGIN + "/*"});
  const tab = tabs.filter(isLibraryTab)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0))[0];
  return tab ? {tab, temporary: false} : {
    tab: await chrome.tabs.create({url: PHOTOS_ORIGIN + "/", active: false}),
    temporary: true,
  };
}

class LibraryAccessError extends Error {}
class LibraryTabError extends LibraryAccessError {}

async function requireLibraryTab(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || !isLibraryTab(tab)) throw new LibraryAccessError(SIGN_IN);
}

async function libraryAccount(tabId) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) throw new LibraryAccessError(SIGN_IN);
  if (tab.pendingUrl && tab.pendingUrl !== tab.url) return null;
  if (!isLibraryTab(tab)) {
    if (tab.status === "loading") return null;
    throw new LibraryAccessError(SIGN_IN);
  }
  try {
    const result = await runInLibrary(tabId, "account", {});
    return result.account || null;
  } catch (error) {
    if (/frame (?:was removed|not found)|no frame|no document|tab was navigated|Google Photos did not respond/i.test(error.message)) {
      return null;
    }
    throw error;
  }
}

async function waitForLibraryTab(tabId, connected, expectedAccount) {
  const deadline = Date.now() + 45000;
  while (connected() && Date.now() < deadline) {
    const account = await libraryAccount(tabId).catch(async (error) => {
      if (error instanceof LibraryTabError && (await chrome.tabs.get(tabId).catch(() => null))?.status === "loading") {
        return null;
      }
      throw error;
    });
    if (account) {
      if (expectedAccount && expectedAccount !== account) {
        throw new LibraryAccessError("Open Google Photos in the same account used to import this batch, then retry.");
      }
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (connected()) throw new LibraryAccessError("Could not connect to the signed-in Google Photos session. Open your library and retry.");
}

async function openTrashLibrary({account, accountSlot}) {
  const tabs = (await chrome.tabs.query({url: PHOTOS_ORIGIN + "/*"})).filter(isLibraryTab)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  const accounts = await Promise.allSettled(tabs.map((tab) => libraryAccount(tab.id)));
  const ready = accounts.findIndex((result) => result.status === "fulfilled" && result.value === account);
  if (ready >= 0) return {tab: tabs[ready], temporary: false};
  const slot = typeof accountSlot === "string" && /^\d{1,3}$/.test(accountSlot) ? accountSlot : null;
  const waiting = tabs.find((tab, index) => {
    if (accounts[index].status !== "fulfilled" || accounts[index].value) return false;
    return slot === null || slot === libraryTabSlot(tab);
  });
  const blocked = tabs[accounts.findIndex((result) => result.status === "rejected" && result.reason instanceof LibraryTabError)];
  const blockedSlot = blocked && libraryTabSlot(blocked);
  return waiting ? {tab: waiting, temporary: false} : openFreshTrashLibrary(slot ?? blockedSlot);
}

async function openFreshTrashLibrary(accountSlot) {
  const path = typeof accountSlot === "string" && /^\d{1,3}$/.test(accountSlot) ? `/u/${accountSlot}/` : "/";
  return {
    tab: await chrome.tabs.create({url: PHOTOS_ORIGIN + path, active: true}),
    temporary: true,
  };
}

async function runInLibrary(tabId, action, options) {
  if (action !== "pickerItem") await requireLibraryTab(tabId);
  const [{result}] = await chrome.scripting.executeScript({
    target: {tabId}, world: "MAIN", injectImmediately: true, func: googlePhotosLibrary, args: [action, options],
  }).catch(async (error) => {
    if (!/cannot access (?:contents of|a) (?:the )?(?:page|url)|host permission/i.test(error.message)) throw error;
    if (!await chrome.permissions.contains(PHOTOS_PERMISSION)) throw new LibraryAccessError(SITE_ACCESS);
    if (action !== "pickerItem") await requireLibraryTab(tabId);
    throw new LibraryTabError(TAB_ACCESS);
  });
  if (!result || result.error) throw new Error(result?.error || "Google Photos did not respond.");
  return result;
}

async function libraryPreview(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !/^lh\d+\.googleusercontent\.com$/.test(url.hostname)) {
    throw new Error("Unrecognized Google Photos preview URL.");
  }
  url.pathname = url.pathname.replace(/=[^/]+$/, "") + "=w1600-h1600";
  const response = await fetch(url, {credentials: "include", redirect: "error", signal: AbortSignal.timeout(12000)});
  if (!response.ok) throw new Error("Google Photos could not download the preview.");
  const bitmap = await createImageBitmap(await response.blob());
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)),
      Math.max(1, Math.round(bitmap.height * scale)));
    const ctx = canvas.getContext("2d", {alpha: false});
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const jpeg = await canvas.convertToBlob({type: "image/jpeg", quality: 0.88});
    const bytes = new Uint8Array(await jpeg.arrayBuffer());
    if (bytes.length > 1_125_000) throw new Error("The Google Photos preview is too large.");
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 8192) {
      binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    }
    return btoa(binary);
  } finally {
    bitmap.close();
  }
}

function pickerAssetOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.port ||
      !/^(?:photos\.fife\.usercontent\.google\.com|lh3\.google\.com|lh\d+\.googleusercontent\.com)$/.test(url.hostname)) {
    return null;
  }
  return url.origin;
}

async function downloadPickerAsset(asset, cancelled) {
  const origin = pickerAssetOrigin(asset.url);
  if (!origin) return {skipped: "Unknown Google Photos download host"};
  if (!await chrome.permissions.contains({origins: [origin + "/*"]})) {
    return {skipped: "Enable Google Photos download access from the extension popup"};
  }
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(30000)]);
  let response;
  try {
    response = await fetch(asset.url, {credentials: "omit", signal});
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      response = await fetch(asset.url, {credentials: "include", signal});
    }
    if (!response.ok || !response.body) return {skipped: `Google Photos download returned HTTP ${response.status}`};
    const mime = response.headers.get("Content-Type") || "";
    if ((response.redirected && !pickerAssetOrigin(response.url)) ||
        (mime && !mime.startsWith("image/") && !mime.startsWith("application/octet-stream"))) {
      await response.body.cancel();
      return {skipped: "Google Photos returned a non-image download"};
    }
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    for (;;) {
      const {value, done} = await reader.read();
      if (done) return size ? {blob: new Blob(parts)} : {skipped: "Google Photos returned an empty download"};
      size += value.byteLength;
      if (size > 100 * 1024 * 1024) {
        await reader.cancel();
        return {skipped: "Image exceeds 100 MB"};
      }
      parts.push(value);
    }
  } catch {
    return {skipped: "Google Photos blocked the download"};
  }
}

async function sendPickerBytes(blob, key, connected, send) {
  for (let offset = 0; connected() && offset < blob.size; offset += 512 * 1024) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + 512 * 1024).arrayBuffer());
    if (!connected()) return;
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    send({type: "pickerChunk", key, offset, data: btoa(binary)});
  }
}

async function importPickerItems(tabId, keys, session, controller, upload, send) {
  const {signal} = controller;
  const first = await runInLibrary(tabId, "pickerItem", {mediaKey: keys[0], session});
  const {account} = first;
  const remaining = keys.entries();

  async function downloadNext() {
    for (const [index, key] of remaining) {
      if (signal.aborted) return;
      const {assets, skipped, ...item} = index === 0 ? first :
        await runInLibrary(tabId, "pickerItem", {mediaKey: key, account, session});
      if (signal.aborted) return;
      let reason = skipped || "Google Photos supplied no full-size image URL";
      let downloaded = false;
      for (const asset of assets || []) {
        if (signal.aborted) return;
        const result = await downloadPickerAsset(asset, signal);
        if (signal.aborted) return;
        if (result.blob) {
          await sendPickerBytes(result.blob, key, () => !signal.aborted, send);
          if (signal.aborted) return;
          await upload({...item, size: result.blob.size, dimensions: asset.dimensions});
          downloaded = true;
          break;
        }
        if (!reason.startsWith("Enable Google Photos")) reason = result.skipped;
      }
      if (!downloaded) send({type: "pickerSkipped", key, reason});
    }
  }

  // Limit the number of full-size downloads and uploads held in memory.
  const workers = Array.from({length: Math.min(keys.length, 4)}, () => downloadNext());
  try {
    await Promise.all(workers);
  } catch (error) {
    controller.abort();
    await Promise.allSettled(workers);
    throw error;
  }
}

async function scanLibrary(tabId, limit, connected, upload, signal, send) {
  const cursors = new Set();
  const seen = new Set();
  let cursor = null;
  let account;
  let count = 0;
  let skipped = 0;
  do {
    const page = await runInLibrary(tabId, "page", {cursor, account});
    account = page.account;
    for (const {url, ...item} of page.items) {
      if (!connected()) return {count, skipped};
      if (seen.has(item.mediaKey)) continue;
      seen.add(item.mediaKey);
      if (chrome.runtime.getManifest().short_name === 'SW Offline') {
        const full = new URL(url);
        full.pathname = full.pathname.replace(/=[^/]+$/, '') + '=d';
        const result = await downloadPickerAsset({url:full.href}, signal);
        if (!result.blob) throw new Error(result.skipped);
        await sendPickerBytes(result.blob, item.mediaKey, connected, send);
        if (!connected()) return {count, skipped};
        await upload({...item, account, size:result.blob.size});
        if (++count === limit) break;
        continue;
      }
      const preview = await libraryPreview(url).catch(() => null);
      if (!preview) {
        skipped++;
        continue;
      }
      if (!connected()) return {count, skipped};
      await upload({...item, account, preview});
      count++;
      if (count === limit) break;
    }
    cursor = page.cursor;
    if (cursor && cursors.has(cursor)) throw new Error("Google Photos repeated a library page.");
    cursors.add(cursor);
  } while (connected() && count < limit && cursor && cursors.size < 50);
  return {count, skipped};
}

function validTrashItem(item) {
  return item && /^[a-f0-9]{32}$/.test(item.key) && /^[a-f0-9]{64}$/.test(item.account) &&
    /^[A-Za-z0-9_-]{1,256}$/.test(item.mediaKey) && /^[!-~]{1,512}$/.test(item.dedupKey);
}

chrome.runtime.onConnectExternal.addListener((port) => {
  if (chrome.runtime.getManifest().short_name === 'SW Offline') return;
  if (SORTER_ORIGINS.has(port.sender?.origin)) handleLibraryPort(port);
});
chrome.runtime.onConnect.addListener((port) => {
  if (port.sender?.id === chrome.runtime.id && port.sender.origin === self.location.origin) handleLibraryPort(port);
});

function handleLibraryPort(port) {
  if (port.name !== LIBRARY_PORT) return;
  let connected = true;
  const pendingUploads = new Map();
  let confirmSelection;
  const controller = new AbortController();
  port.onDisconnect.addListener(() => {
    connected = false;
    controller.abort();
    confirmSelection?.reject(new Error("ShutterWinn disconnected."));
  });
  controller.signal.addEventListener("abort", () => {
    for (const {reject} of pendingUploads.values()) reject(new Error("ShutterWinn disconnected."));
    pendingUploads.clear();
  }, {once: true});
  function send(message) {
    if (connected) port.postMessage(message);
  }
  function upload(item) {
    return new Promise((resolve, reject) => {
      pendingUploads.set(item.mediaKey, {resolve, reject});
      send({type: "libraryItem", item});
    });
  }

  port.onMessage.addListener(async (message) => {
    const {action, limit, items, mediaKey, url, session} = message || {};
    if (action === "pickerConfirmed" && confirmSelection) {
      confirmSelection.resolve();
      confirmSelection = undefined;
      return;
    }
    if (action === "uploaded") {
      const pending = pendingUploads.get(mediaKey);
      pendingUploads.delete(mediaKey);
      pending?.resolve();
      return;
    }
    if (chrome.runtime.getManifest().short_name === 'SW Offline' && action !== 'scanLibrary') return;
    const retry = action === "retryTrashLibrary";
    const trash = retry || action === "trashLibrary";
    if (!trash && action !== "scanLibrary" && action !== "scanPickerImages") return;
    if (libraryBusy) {
      send({type: "error", message: "Another Google Photos operation is running."});
      return;
    }
    libraryBusy = true;
    let library;
    try {
      send({type: "started"});
      if (action === "scanLibrary" && (!Number.isInteger(limit) || limit < 1 || limit > 500)) {
        throw new Error("Choose between 1 and 500 Google Photos images.");
      }
      if (trash && (!Array.isArray(items) || !items.length || items.length > 500 ||
          !items.every(validTrashItem) || items.some((item) => item.account !== items[0].account) ||
          new Set(items.map((item) => item.dedupKey)).size !== items.length)) {
        throw new Error("The selected Google Photos library IDs are invalid.");
      }
      if (action === "scanPickerImages") {
        if (!await chrome.permissions.contains(PHOTOS_PERMISSION)) {
          throw new LibraryAccessError(SITE_ACCESS);
        }
        library = {tab: await chrome.tabs.create({url: "about:blank", active: true}), temporary: true};
        const keys = await capturePicker(library.tab.id, url, session, controller.signal);
        if (!connected) return;
        await new Promise((resolve, reject) => {
          confirmSelection = {resolve, reject};
          send({type: "pickerSelection", keys});
        });
        await importPickerItems(library.tab.id, keys, session, controller, upload, send);
        send({type: "complete"});
        return;
      }
      const trashTarget = trash ? items[0] : null;
      if (trashTarget) {
        if (!await chrome.permissions.contains(PHOTOS_PERMISSION)) throw new LibraryAccessError(SITE_ACCESS);
        send({type: "connecting"});
      }
      library = trashTarget ? await openTrashLibrary(trashTarget) : await openLibraryTab();
      try {
        await waitForLibraryTab(library.tab.id, () => connected, trashTarget?.account);
      } catch (error) {
        if (!trashTarget || library.temporary || !connected || !(error instanceof LibraryTabError)) throw error;
        const slot = libraryTabSlot(library.tab);
        library = await openFreshTrashLibrary(trashTarget.accountSlot || slot);
        await waitForLibraryTab(library.tab.id, () => connected, trashTarget.account);
      }
      if (!connected) return;
      if (action === "scanLibrary") {
        const result = await scanLibrary(library.tab.id, limit, () => connected, upload, controller.signal, send);
        send({type: "complete", ...result});
      } else {
        for (const item of items) {
          if (!connected) return;
          send({type: "progress", key: item.key, state: "opening"});
          let result;
          try {
            if (retry) {
              result = await runInLibrary(library.tab.id, "checkTrash", item);
              if (!connected) return;
            }
            if (!retry || result.state === "ready") result = await runInLibrary(library.tab.id, "trash", item);
          } catch (error) {
            const denied = error instanceof LibraryAccessError;
            send({type: "progress", key: item.key, state: denied && !retry ? "skipped" : "unconfirmed",
              ...(denied && {reason: error.message})});
            throw error;
          }
          send({type: "progress", key: item.key, ...result});
          if (result.state === "unconfirmed") break;
        }
        send({type: "complete"});
      }
    } catch (error) {
      send({type: "error", message: error.message || "Google Photos could not complete the request."});
    } finally {
      libraryBusy = false;
      if (library?.temporary) await chrome.tabs.remove(library.tab.id).catch(() => {});
    }
  });
}
