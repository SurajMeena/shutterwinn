const SORTER_ORIGINS = new Set(["http://127.0.0.1:8765", "http://localhost:8765"]);
const LIBRARY_PORT = "shutterwinn-library";
const PHOTOS_ORIGIN = "https://photos.google.com";
const PHOTOS_PERMISSION = {origins: [PHOTOS_ORIGIN + "/*"]};
const IMPORT_ACCESS = {origins: [
  ...PHOTOS_PERMISSION.origins, "https://*.googleusercontent.com/*",
  "https://photos.fife.usercontent.google.com/*", "https://lh3.google.com/*",
]};
const SIGN_IN = "Sign in at photos.google.com in this Chrome profile, open your photo library, and retry.";
const SITE_ACCESS = "Chrome blocked Google Photos access. Open the ShutterWinn extension popup, choose Enable Google Photos access, and retry.";
const TAB_ACCESS = "The browser has granted Google Photos access, but the extension could not connect to this tab. Reload your Google Photos library and retry.";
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

function isPhotosPage(tab) {
  if (!tab?.url) return false;
  try {
    const {origin, pathname} = new URL(tab.url);
    return origin === PHOTOS_ORIGIN && !/^\/(?:u\/\d+\/)?integration\//.test(pathname);
  } catch {
    return false;
  }
}

// Extension review pages may connect without sender.tab. Only fall back
// to the active page if its URL matches the sender that opened this port.
async function reviewTabId(sender) {
  if (sender.tab?.id != null) return sender.tab.id;
  const [active] = await chrome.tabs.query({active: true, lastFocusedWindow: true}).catch(() => []);
  return active?.url === sender.url ? active?.id : undefined;
}

async function returnToReview(tabId, origin) {
  if (tabId == null) return false;
  try {
    const tab = await chrome.tabs.get(tabId);
    const url = new URL(tab.pendingUrl || tab.url);
    if (url.protocol + "//" + url.host !== origin || !url.pathname.startsWith("/review/")) return false;
    const current = await chrome.tabs.update(tabId, {active: true});
    await chrome.windows.update(current.windowId, {focused: true});
    return true;
  } catch {
    // A closed or inaccessible tab should never prevent an import.
    return false;
  }
}

async function openSelectionTab() {
  const tabs = (await chrome.tabs.query({url: PHOTOS_ORIGIN + "/*"})).filter(isPhotosPage)
    .sort((a, b) => (b.lastAccessed || 0) - (a.lastAccessed || 0));
  if (tabs[0]) {
    await chrome.tabs.update(tabs[0].id, {active: true}).catch(() => {});
    if (tabs[0].windowId != null) await chrome.windows.update(tabs[0].windowId, {focused: true}).catch(() => {});
    return {tab: tabs[0], temporary: false};
  }
  return {tab: await chrome.tabs.create({url: PHOTOS_ORIGIN + "/", active: true}), temporary: false};
}

// Floating selection bar injected into the user's normal Google Photos tab (ISOLATED world).
function mountInPageSelector(token, limit) {
  const KEY = "__shutterwinnSelector";
  const previous = window[KEY];
  if (previous) {
    previous.destroy();
  }
  const PHOTO_HREF = /\/photo\/([A-Za-z0-9_-]{1,256})(?:[/?#]|$)/;
  function photoKeysIn(node) {
    const keys = new Set();
    for (const link of node.querySelectorAll('a[href*="/photo/"]')) {
      const match = PHOTO_HREF.exec(link.getAttribute("href") || "");
      if (match) keys.add(match[1]);
    }
    return keys;
  }
  function selectedKeys() {
    const keys = new Set();
    for (const checkbox of document.querySelectorAll('[role="checkbox"][aria-checked="true"]')) {
      let node = checkbox;
      for (let depth = 0; depth < 6 && node && node !== document.body; depth += 1) {
        const found = photoKeysIn(node);
        if (found.size === 1) {
          keys.add([...found][0]);
          break;
        }
        if (found.size > 1) break;
        node = node.parentElement;
      }
    }
    return [...keys];
  }

  const host = document.createElement("div");
  host.id = "shutterwinn-selector-host";
  host.style.cssText = "all:initial;position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;pointer-events:auto;";
  const shadow = host.attachShadow({mode: "open"});
  shadow.innerHTML = `
    <style>
      .bar {
        display:flex;align-items:center;gap:12px;padding:10px 12px 10px 16px;
        border-radius:16px;background:rgba(29,40,36,0.95);color:#f3faf5;
        border:1px solid #35473f;
        box-shadow:0 16px 40px rgba(0,0,0,0.45);
        backdrop-filter:blur(16px);-webkit-backdrop-filter:blur(16px);
        font:500 13.5px/1.3 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
        max-width:calc(100vw - 24px);
      }
      .dot { width:8px;height:8px;border-radius:50%;background:#90dfbc;flex:none; }
      .copy { display:flex;flex-direction:column;gap:1px;min-width:0; }
      .title { font-weight:600;white-space:nowrap; }
      .hint { font-size:11.5px;color:#b2c5bb;white-space:nowrap; }
      .hint.warn { color:#ffda94; }
      .actions { display:flex;align-items:center;gap:6px;margin-left:4px; }
      button {
        font:600 13px/1 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;
        border-radius:10px;padding:9px 13px;cursor:pointer;border:1px solid transparent;white-space:nowrap;
      }
      button:focus-visible { outline:2px solid #83ddba;outline-offset:2px; }
      .cancel { background:#26362e;color:#dbe8df;border-color:#53695f; }
      .cancel:hover { background:#35473f;color:#f3faf5; }
      .import { background:#17634e;color:#fff; }
      .import:hover:not(:disabled) { background:#104b3b; }
      .import:disabled { opacity:0.5;cursor:not-allowed; }
      @media (max-width:520px) { .hint { display:none; } .bar { gap:8px;padding:8px 10px 8px 12px; } }
    </style>
    <div class="bar" role="dialog" aria-label="ShutterWinn photo selection">
      <span class="dot" aria-hidden="true"></span>
      <div class="copy">
        <span class="title" id="sw-count">Select photos in Google Photos</span>
        <span class="hint" id="sw-hint">Check photos in your timeline, an album, or search</span>
      </div>
      <div class="actions">
        <button type="button" class="cancel" id="sw-cancel">Cancel</button>
        <button type="button" class="import" id="sw-import" disabled>Import selected</button>
      </div>
    </div>
  `;
  const countEl = shadow.getElementById("sw-count");
  const hintEl = shadow.getElementById("sw-hint");
  const importBtn = shadow.getElementById("sw-import");
  const cancelBtn = shadow.getElementById("sw-cancel");
  let destroyed = false;
  let timer = null;

  function render() {
    if (destroyed) return;
    const keys = selectedKeys();
    const count = keys.length;
    if (!count) {
      countEl.textContent = "Select photos in Google Photos";
      hintEl.textContent = "Check photos in your timeline, an album, or search";
      hintEl.className = "hint";
      importBtn.textContent = "Import selected";
      importBtn.disabled = true;
    } else if (count > limit) {
      countEl.textContent = `${count} selected (max ${limit})`;
      hintEl.textContent = `Deselect ${count - limit} to continue`;
      hintEl.className = "hint warn";
      importBtn.textContent = "Import selected";
      importBtn.disabled = true;
    } else {
      countEl.textContent = `${count} ${count === 1 ? "photo" : "photos"} selected`;
      hintEl.textContent = "Click Import when you're ready";
      hintEl.className = "hint";
      importBtn.textContent = `Import ${count}`;
      importBtn.disabled = false;
    }
  }
  function schedule() {
    if (timer || destroyed) return;
    timer = setTimeout(() => { timer = null; render(); }, 100);
  }
  function destroy(keepNotice = false) {
    if (destroyed) return;
    destroyed = true;
    if (timer) clearTimeout(timer);
    observer.disconnect();
    document.removeEventListener("click", schedule, true);
    document.removeEventListener("keyup", schedule, true);
    if (!keepNotice) host.remove();
    if (window[KEY]?.token === token) delete window[KEY];
  }
  const observer = new MutationObserver(schedule);
  observer.observe(document.documentElement, {subtree: true, attributes: true, attributeFilter: ["aria-checked"], childList: true});
  document.addEventListener("click", schedule, true);
  document.addEventListener("keyup", schedule, true);
  cancelBtn.addEventListener("click", () => {
    destroy();
    chrome.runtime.sendMessage({type: "shutterwinnInPageSelection", token, cancelled: true}).catch(() => {});
  });
  importBtn.addEventListener("click", () => {
    const keys = selectedKeys();
    if (!keys.length || keys.length > limit) return render();
    destroy(true);
    shadow.querySelector(".actions").remove();
    countEl.setAttribute("role", "status");
    countEl.textContent = "Return to ShutterWinn to follow the import";
    hintEl.textContent = "You can leave this Google Photos tab open.";
    const dismiss = () => {
      document.removeEventListener("visibilitychange", dismiss);
      host.remove();
    };
    document.addEventListener("visibilitychange", dismiss);
    setTimeout(dismiss, 10000);
    chrome.runtime.sendMessage({type: "shutterwinnInPageSelection", token, keys}).catch(() => {
      countEl.textContent = "Return to ShutterWinn and retry the import";
      hintEl.textContent = "The extension disconnected.";
    });
  });
  (document.body || document.documentElement).appendChild(host);
  window[KEY] = {token, destroy};
  render();
}

function removeInPageSelector() {
  window.__shutterwinnSelector?.destroy?.();
}

const inPageSelections = new Map();
chrome.runtime.onMessage.addListener((message, sender) => {
  if (message?.type !== "shutterwinnInPageSelection" || !sender.tab?.id) return;
  const pending = inPageSelections.get(message.token);
  if (!pending || pending.tabId !== sender.tab.id) return;
  if (message.cancelled) {
    pending.reject(new Error("Google Photos selection cancelled."));
  } else if (Array.isArray(message.keys) && message.keys.length > 0 && message.keys.length <= 500 &&
      message.keys.every((key) => typeof key === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(key))) {
    pending.resolve([...new Set(message.keys)]);
  }
});

async function selectPhotosInPage(tabId, signal, limit = 500) {
  const token = crypto.randomUUID();
  const inject = () => chrome.scripting.executeScript({
    target: {tabId}, func: mountInPageSelector, args: [token, limit],
  }).catch(() => {
    inPageSelections.get(token)?.reject(new LibraryAccessError(TAB_ACCESS));
  });
  const keys = new Promise((resolve, reject) => {
    inPageSelections.set(token, {tabId, resolve, reject});
  });
  const onUpdated = (updatedId, info, tab) => {
    if (updatedId === tabId && info.status === "complete" && isPhotosPage(tab)) void inject();
  };
  const onRemoved = (removedId) => {
    if (removedId === tabId) inPageSelections.get(token)?.reject(new Error("Google Photos closed before importing."));
  };
  const stop = () => inPageSelections.get(token)?.reject(new Error("Google Photos selection cancelled."));
  const timer = setTimeout(() => inPageSelections.get(token)?.reject(new Error("Google Photos selection timed out.")), 900000);
  chrome.tabs.onUpdated.addListener(onUpdated);
  chrome.tabs.onRemoved.addListener(onRemoved);
  signal.addEventListener("abort", stop, {once: true});
  try {
    if (signal.aborted) stop();
    else void inject();
    return await keys;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
    inPageSelections.delete(token);
    await chrome.scripting.executeScript({target: {tabId}, func: removeInPageSelector}).catch(() => {});
  }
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
  if (action === "libraryItem" || action === "account") {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab || !isPhotosPage(tab)) throw new LibraryAccessError(SIGN_IN);
  } else if (action !== "pickerItem") {
    await requireLibraryTab(tabId);
  }
  const [{result}] = await chrome.scripting.executeScript({
    target: {tabId}, world: "MAIN", injectImmediately: true, func: googlePhotosLibrary, args: [action, options],
  }).catch(async (error) => {
    if (!/cannot access (?:contents of|a) (?:the )?(?:page|url)|host permission/i.test(error.message)) throw error;
    if (!await chrome.permissions.contains(PHOTOS_PERMISSION)) throw new LibraryAccessError(SITE_ACCESS);
    if (action === "libraryItem" || action === "account") {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (!tab || !isPhotosPage(tab)) throw new LibraryAccessError(SIGN_IN);
    } else if (action !== "pickerItem") {
      await requireLibraryTab(tabId);
    }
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
    // Google can redirect an unauthenticated image request to its sign-in page.
    const options = {redirect: "manual", signal};
    response = await fetch(asset.url, {...options, credentials: "omit"});
    if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      response = await fetch(asset.url, {...options, credentials: "include"});
    }
    if (response.type === "opaqueredirect" || response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      return {skipped: "Google Photos did not grant download access. Check that Chrome is signed in to the account that selected the photo, then retry."};
    }
    if (!response.ok || !response.body) return {skipped: `Google Photos download returned HTTP ${response.status}`};
    const mime = response.headers.get("Content-Type") || "";
    if (mime && !mime.startsWith("image/") && !mime.startsWith("application/octet-stream")) {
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

async function importPickerItems(tabId, keys, session, controller, upload, send, expectedAccount) {
  const {signal} = controller;
  const itemAction = session ? "pickerItem" : "libraryItem";
  const itemParams = (mediaKey, account) => session
    ? {mediaKey, session, ...(account && {account})}
    : {mediaKey, ...(account && {account})};
  const first = await runInLibrary(tabId, itemAction, itemParams(keys[0], expectedAccount));
  const {account} = first;
  const remaining = keys.entries();

  async function downloadNext() {
    for (const [index, key] of remaining) {
      if (signal.aborted) return;
      const {assets, skipped, ...item} = index === 0 ? first :
        await runInLibrary(tabId, itemAction, itemParams(key, account));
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

async function scanLibrary(tabId, limit, connected, upload, signal, send, filters = {}) {
  const cursors = new Set();
  const seen = new Set();
  const startMs = Number.isFinite(filters.startMs) ? filters.startMs : null;
  const endMs = Number.isFinite(filters.endMs) ? filters.endMs : null;
  const fullSize = filters.fullSize === true;
  const maxPages = (startMs !== null || endMs !== null) ? 500 : 50;
  let cursor = null;
  let account;
  let count = 0;
  let skipped = 0;
  const matched = [];
  do {
    const page = await runInLibrary(tabId, "page", {cursor, account, startMs, endMs, keysOnly: fullSize});
    account = page.account;
    for (const {url, ...item} of page.items) {
      if (!connected()) return {count, skipped};
      if (seen.has(item.mediaKey)) continue;
      seen.add(item.mediaKey);
      if (fullSize) {
        matched.push(item.mediaKey);
        if (matched.length === limit) break;
        continue;
      }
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
    if (fullSize) send({type: "scanListing", found: matched.length, limit});
    if (startMs !== null && page.oldestMs !== null && page.oldestMs < startMs - 86_400_000) {
      cursor = null;
      break;
    }
    if ((fullSize ? matched.length : count) >= limit) break;
    cursor = page.cursor;
    if (cursor && cursors.has(cursor)) throw new Error("Google Photos repeated a library page.");
    cursors.add(cursor);
  } while (connected() && (fullSize ? matched.length : count) < limit && cursor && cursors.size < maxPages);
  if (fullSize && connected() && cursor && cursors.size >= maxPages && matched.length < limit) {
    throw new Error("The scan reached its page limit before finishing. Select photos directly in Google Photos.");
  }
  if (fullSize) return {keys: matched, account, count: matched.length, skipped};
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
    const {action, limit, items, mediaKey, url, session, startMs, endMs, fullSize} = message || {};
    if (action === "checkExtension" || action === "requestImportAccess") {
      try {
        // Keep request() in the click message handler, before any asynchronous work.
        if (action === "requestImportAccess") await chrome.permissions.request(IMPORT_ACCESS);
        const granted = await chrome.permissions.contains(IMPORT_ACCESS);
        send({type: "available", granted});
      } catch {
        send({type: "available", granted: false});
      }
      return;
    }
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
    if (!trash && action !== "scanLibrary" && action !== "scanPickerImages" && action !== "selectInPage") return;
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
      if (action === "scanLibrary" && chrome.runtime.getManifest().short_name !== "SW Offline" &&
          (!Number.isFinite(startMs) || !Number.isFinite(endMs) || startMs > endMs)) {
        throw new Error("Choose a year or date range before scanning Google Photos.");
      }
      if (trash && (!Array.isArray(items) || !items.length || items.length > 500 ||
          !items.every(validTrashItem) || items.some((item) => item.account !== items[0].account) ||
          new Set(items.map((item) => item.dedupKey)).size !== items.length)) {
        throw new Error("The selected Google Photos library IDs are invalid.");
      }
      if (!trash && !await chrome.permissions.contains(IMPORT_ACCESS)) {
        throw new LibraryAccessError(SITE_ACCESS);
      }
      if (action === "selectInPage") {
        const reviewId = await reviewTabId(port.sender);
        library = await openSelectionTab();
        const deadline = Date.now() + 45000;
        let selectionAccount;
        while (connected && Date.now() < deadline) {
          const tabCheck = await chrome.tabs.get(library.tab.id).catch(() => null);
          if (!tabCheck) throw new LibraryAccessError(SIGN_IN);
          if ((tabCheck.pendingUrl && tabCheck.pendingUrl !== tabCheck.url) || !isPhotosPage(tabCheck)) {
            if (tabCheck.status === "loading") {
              await new Promise((resolve) => setTimeout(resolve, 400));
              continue;
            }
            throw new LibraryAccessError(SIGN_IN);
          }
          const check = await runInLibrary(library.tab.id, "account", {}).catch((error) => {
            if (error instanceof LibraryTabError) return {loading: true};
            if (/frame (?:was removed|not found)|no frame|no document|tab was navigated|Google Photos did not respond/i.test(error.message)) {
              return {loading: true};
            }
            throw error;
          });
          if (check.account) {
            selectionAccount = check.account;
            break;
          }
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        if (!connected) return;
        if (!selectionAccount) throw new LibraryAccessError(SIGN_IN);
        const keys = await selectPhotosInPage(library.tab.id, controller.signal, limit || 500);
        if (!connected) return;
        await returnToReview(reviewId, port.sender.origin);
        if (!connected) return;
        await new Promise((resolve, reject) => {
          confirmSelection = {resolve, reject};
          send({type: "pickerSelection", keys});
        });
        await importPickerItems(library.tab.id, keys, null, controller, upload, send, selectionAccount);
        send({type: "complete"});
        return;
      }
      if (action === "scanPickerImages") {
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
        const result = await scanLibrary(library.tab.id, limit, () => connected, upload, controller.signal, send, {startMs, endMs, fullSize});
        if (!connected) return;
        if (fullSize) {
          if (!result.keys.length) {
            throw new Error("No Google Photos images matched the selected scan scope.");
          }
          send({type: "scanMatched", count: result.keys.length});
          await importPickerItems(library.tab.id, result.keys, null, controller, upload, send, result.account);
          send({type: "complete", count: result.keys.length, skipped: result.skipped});
        } else {
          send({type: "complete", ...result});
        }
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
