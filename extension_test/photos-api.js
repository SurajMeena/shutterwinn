// Injected into the Google Photos tab so session credentials stay in that page.
// Timeline, metadata, and Trash RPC formats follow Google Photos Toolkit.
async function googlePhotosLibrary(action, options) {
  const path = location.pathname;
  const route = /^\/(?:u\/(\d+)(?:\/|$))?/.exec(path);
  if (location.origin !== "https://photos.google.com" || !route) {
    return {error: "Open your Google Photos library in Chrome."};
  }
  const session = window.WIZ_global_data;
  const email = session?.oPEP7c;
  const apiPath = typeof session?.eptZe === "string" &&
    /^\/(?:u\/(\d+)\/)?_\/PhotosUi\/?$/.exec(session.eptZe);
  if (!session?.SNlM0e || !session.FdrFJe || !session.cfb2h || typeof email !== "string" || !email ||
      !apiPath || (apiPath[1] && apiPath[1] !== (route[1] || "0"))) {
    if (action === "account") return {loading: true};
    return {error: "Sign in to Google Photos and open your library before continuing."};
  }
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(email.trim().toLowerCase()));
  const account = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
  if (options.account && options.account !== account) {
    return {error: "Open Google Photos in the same account used to import this batch."};
  }

  async function rpc(method, args) {
    if (location.pathname !== path || window.WIZ_global_data?.oPEP7c !== email) {
      throw new Error("Google Photos changed during the request");
    }
    const params = new URLSearchParams({
      rpcids: method, "source-path": path, "f.sid": session.FdrFJe,
      bl: session.cfb2h, pageId: "none", rt: "c",
    });
    const body = new URLSearchParams({
      at: session.SNlM0e,
      "f.req": JSON.stringify([[[method, JSON.stringify(args), null, "generic"]]]),
    });
    const endpoint = session.eptZe.replace(/\/?$/, "/") + "data/batchexecute";
    const response = await fetch(endpoint + "?" + params, {
      method: "POST", credentials: "same-origin", redirect: "error",
      body, signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error("Google Photos request failed");
    for (const line of (await response.text()).split("\n")) {
      if (!line.trimStart().startsWith("[[")) continue;
      const envelope = JSON.parse(line).find((row) => row?.[0] === "wrb.fr" && row[1] === method);
      if (!envelope) continue;
      const status = Array.isArray(envelope[5]) ? envelope[5][0] : envelope[5];
      if ((status != null && status !== 0) || typeof envelope[2] !== "string") break;
      const payload = JSON.parse(envelope[2]);
      if (Array.isArray(payload)) return payload;
      break;
    }
    throw new Error("Google Photos did not return a valid response");
  }

  if (action === "account") return {account};

  if (action === "page") {
    const [rows, cursor] = await rpc("lcxiM", [options.cursor, null, 100, null, 1, 1]);
    if (rows != null && !Array.isArray(rows)) throw new Error("Unknown Google Photos timeline response");
    const hasStart = Number.isFinite(options.startMs);
    const hasEnd = Number.isFinite(options.endMs);
    let oldestMs = Infinity;
    for (const row of rows || []) {
      if (Array.isArray(row) && Number.isFinite(row[2]) && row[2] < oldestMs) oldestMs = row[2];
    }
    const items = (rows || []).filter((row) => {
      if (!Array.isArray(row) || typeof row[0] !== "string" || typeof row[3] !== "string" || !row[3] ||
          typeof row[1]?.[0] !== "string" || row.at(-1)?.[76647426] ||
          row[7]?.some?.((flag) => flag?.includes?.(27))) {
        return false;
      }
      if (hasStart || hasEnd) {
        if (!Number.isFinite(row[2])) return false;
        if (hasStart && row[2] < options.startMs) return false;
        if (hasEnd && row[2] > options.endMs) return false;
      }
      return true;
    });
    // Full-size imports fetch metadata per photo. Avoid a redundant RPC on each page.
    if (options.keysOnly) {
      return {
        account, cursor: typeof cursor === "string" && cursor ? cursor : null,
        oldestMs: Number.isFinite(oldestMs) ? oldestMs : null,
        items: items.map(row => ({mediaKey: row[0]})),
      };
    }
    const names = new Map();
    if (items.length) {
      const fields = Array(35).fill(null);
      fields[24] = [];
      fields.push([]);
      try {
        const metadata = await rpc("EWgK9e", [[[items.map((row) => [row[0]])], [fields]]]);
        for (const entry of metadata[0]?.[1] || []) {
          if (typeof entry[1]?.[3] === "string") names.set(entry[0], entry[1][3]);
        }
      } catch {
        // Names are display metadata. The library and Trash IDs come from the timeline.
      }
    }
    return {
      account, cursor: typeof cursor === "string" && cursor ? cursor : null,
      oldestMs: Number.isFinite(oldestMs) ? oldestMs : null,
      items: items.map((row) => ({
        mediaKey: row[0], dedupKey: row[3], url: row[1][0],
        name: (names.get(row[0]) || `Google Photos · ${row[0].slice(-8)}`).slice(0, 255),
        date: Number.isFinite(row[2]) && Math.abs(row[2]) <= 8.64e15 ? new Date(row[2]).toISOString() : "",
      })),
    };
  }

  if (action === "pickerItem" || action === "libraryItem") {
    if (action === "pickerItem") {
      const picker = /^\/(?:u\/\d+\/)?integration\/picker\/session\/([A-Za-z0-9_-]+)\/?$/.exec(path);
      if (!picker || picker[1] !== options.session) return {error: "The Google Photos Picker session changed."};
    } else if (/^\/(?:u\/\d+\/)?integration\//.test(path)) {
      return {error: "Open your Google Photos library to import selected photos."};
    }
    const key = options.mediaKey;
    const data = await rpc("VrseUb", [key, null, null, null, null]);
    const photo = data[0];
    if (!Array.isArray(photo) || photo[0] !== key || typeof photo[3] !== "string" || !photo[3] ||
        photo.some((field) => field?.[225032867]?.[0])) {
      return {error: "A selected Google Photos library ID could not be verified."};
    }
    if (photo.some((field) => Number(field?.[76647426]?.[0]) > 0)) return {account, skipped: "Video"};

    const width = photo[1]?.[1], height = photo[1]?.[2];
    const dimensions = Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0
      ? [width, height] : null;
    const assets = [data[1], data[7]].filter((url) => typeof url === "string").map((url) => ({url}));
    for (const value of dimensions ? [photo[1]?.[0], data[12]] : []) {
      if (typeof value !== "string" || !value.startsWith("https://")) continue;
      const url = new URL(value);
      url.pathname = url.pathname.replace(/=[^/]*$/, "") + "=d";
      assets.push({url: url.href, dimensions});
    }
    const metadata = await rpc("fDcn4b", [key, 1, null, null, 1]).catch(() => null);
    const name = metadata?.[0]?.[0] === key && typeof metadata[0][2] === "string" ? metadata[0][2] : "";
    return {account, accountSlot: route[1] || "0", mediaKey: key, dedupKey: photo[3], assets,
      name: (name || `Google Photos · ${key.slice(-8)}`).slice(0, 255),
      date: Number.isFinite(photo[2]) && Math.abs(photo[2]) <= 8.64e15 ? new Date(photo[2]).toISOString() : ""};
  }

  if (action !== "trash" && action !== "checkTrash") return {error: "Unknown Google Photos operation."};

  function samePhoto(photo) {
    return Array.isArray(photo) && photo[0] === options.mediaKey && photo[3] === options.dedupKey;
  }

  async function readPhoto() {
    const [photo] = await rpc("VrseUb", [options.mediaKey, null, null, null, null]);
    return samePhoto(photo) ? {trashed: photo.some((field) => Number(field?.[225032867]?.[0]) > 0)} : null;
  }

  async function findInTrash(maxPages) {
    let cursor = null;
    const seen = new Set();
    for (let page = 0; page < maxPages; page++) {
      const [rows, next] = await rpc("zy0IHe", [cursor]);
      if (!Array.isArray(rows) && (rows != null || next || page > 0)) return null;
      if (rows?.some(samePhoto)) return true;
      if (rows?.some((row) => row?.[0] === options.mediaKey || row?.[3] === options.dedupKey)) return null;
      if (!next) return false;
      if (typeof next !== "string" || seen.has(next)) return null;
      seen.add(next);
      cursor = next;
    }
    return null;
  }

  const before = await readPhoto().catch(() => null);
  const alreadyMoved = {state: "moved", reason: "Already in Google Photos Trash."};
  if (before?.trashed) return alreadyMoved;
  if (action === "checkTrash" || !before) {
    const inTrash = await findInTrash(action === "checkTrash" ? 5 : 1).catch(() => null);
    if (inTrash) return alreadyMoved;
    if (action === "checkTrash") {
      if (inTrash === false && before) return {state: "ready"};
      return {state: "unconfirmed", reason: "Could not verify this photo in Google Photos. Check Trash and retry."};
    }
    return {state: "skipped", reason: "Google Photos could not verify this library ID."};
  }
  try {
    await rpc("XwAOJf", [null, 1, [options.dedupKey], 3]);
  } catch {
    // Google can apply the move even when its response is unreadable.
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await readPhoto().catch(() => null);
    if (current?.trashed || await findInTrash(1).catch(() => null)) return {state: "moved"};
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 800));
  }
  return {state: "unconfirmed"};
}
