// Observe the normal Picker commit only for the tab/session ShutterWinn opened.
const pickerCaptures = new Map();
const pickerRequests = new Map();
const PICKER_ROUTE = /^\/(?:u\/\d+\/)?integration\/picker\/session\/([A-Za-z0-9_-]{1,256})\/?$/;
const PICKER_AUTH = /^\/(?:u\/\d+\/)?integration\/picker\/auth\/[A-Za-z0-9_-]{1,1024}\/?$/;
const PICKER_RPC_FILTER = {urls: ["https://photos.google.com/*/data/batchexecute*"], types: ["xmlhttprequest"]};

function readPickerCommit(details, session) {
  if (details.method !== "POST" || details.initiator !== "https://photos.google.com") return null;
  const url = new URL(details.url);
  if (url.searchParams.get("source-path")?.match(PICKER_ROUTE)?.[1] !== session ||
      !url.searchParams.get("rpcids")?.split(",").includes("IZC0Ab")) return null;
  const body = details.requestBody;
  let request = body?.formData?.["f.req"]?.[0];
  if (!request && body?.raw?.length) {
    const decode = new TextDecoder();
    const raw = body.raw.map(({bytes}) => bytes ? decode.decode(bytes, {stream: true}) : "").join("") + decode.decode();
    request = new URLSearchParams(raw).get("f.req");
  }
  try {
    const groups = JSON.parse(request);
    const rpc = groups.flat().find((entry) => entry?.[0] === "IZC0Ab");
    const [[requestSession], rows] = JSON.parse(rpc[1]);
    if (requestSession !== session || !Array.isArray(rows) || !rows.length || rows.length > 500) return null;
    const keys = rows.map((row) => row?.[0]);
    if (new Set(keys).size !== keys.length ||
        !keys.every((key) => typeof key === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(key))) return null;
    return keys;
  } catch {
    return null;
  }
}

chrome.webRequest.onBeforeRequest.addListener((details) => {
  const capture = pickerCaptures.get(details.tabId);
  if (!capture) return;
  const keys = readPickerCommit(details, capture.session);
  if (keys) pickerRequests.set(details.requestId, {tabId: details.tabId, keys});
}, PICKER_RPC_FILTER, ["requestBody"]);

chrome.webRequest.onCompleted.addListener((details) => {
  const pending = pickerRequests.get(details.requestId);
  pickerRequests.delete(details.requestId);
  if (pending && details.statusCode === 200) pickerCaptures.get(pending.tabId)?.resolve(pending.keys);
}, PICKER_RPC_FILTER);

chrome.webRequest.onErrorOccurred.addListener(({requestId}) => pickerRequests.delete(requestId), PICKER_RPC_FILTER);
chrome.tabs.onRemoved.addListener((tabId) => {
  pickerCaptures.get(tabId)?.reject(new Error("The Picker closed before ShutterWinn captured the selection."));
});

async function capturePicker(tabId, url, session, signal) {
  const address = new URL(url);
  if (address.origin !== "https://photos.google.com" || typeof session !== "string" ||
      !/^[A-Za-z0-9_-]{1,256}$/.test(session) ||
      !(PICKER_AUTH.test(address.pathname) || address.pathname.match(PICKER_ROUTE)?.[1] === session)) {
    throw new Error("Google Photos returned an invalid Picker link.");
  }
  const keys = new Promise((resolve, reject) => {
    pickerCaptures.set(tabId, {session, resolve, reject});
  });
  const stop = () => pickerCaptures.get(tabId)?.reject(new Error("Google Photos selection cancelled."));
  const timer = setTimeout(() => pickerCaptures.get(tabId)?.reject(new Error("The Picker selection timed out. Start a new batch.")), 600000);
  signal.addEventListener("abort", stop, {once: true});
  try {
    if (signal.aborted) stop();
    await Promise.all([chrome.tabs.update(tabId, {url: address.href}), keys]);
    return await keys;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
    pickerCaptures.delete(tabId);
    for (const [id, pending] of pickerRequests) {
      if (pending.tabId === tabId) pickerRequests.delete(id);
    }
  }
}
