import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const worker = readFileSync(new URL('../shutterwinn-extension/cull.js', import.meta.url), 'utf8');
function library(runInLibrary) {
  const event = { addListener() {} };
  const runtime = { onMessage: event, onConnect: event, onConnectExternal: event };
  const context = vm.createContext({ URL, chrome: { runtime } });
  vm.runInContext(worker, context);
  context.runInLibrary = runInLibrary;
  return context;
}

const list = (ctx, limit) => ctx.scanLibrary(1, limit, () => true, null, null, () => {}, {fullSize: true});

test('carry the listing account into the first full-size lookup', async () => {
  const ctx = library(async (_, action, options) => {
    if (action === 'page') {
      assert.equal(options.keysOnly, true);
      return { account: 'first', items: [{mediaKey: 'a'}], cursor: null };
    }
    assert.equal(options.account, 'first');
    throw new Error('account changed');
  });
  const result = await list(ctx, 1);
  await assert.rejects(ctx.importPickerItems(1, result.keys, null, new AbortController(),
    null, null, result.account), /account changed/);
});

test('stop at the requested number of distinct photos even if the last cursor repeats', async () => {
  const ctx = library(async (_, action, {cursor}) => ({
    account: 'first', cursor: 'next', items: (cursor ? ['a', 'b'] : ['a']).map(mediaKey => ({mediaKey})),
  }));
  assert.deepEqual(Array.from((await list(ctx, 2)).keys), ['a', 'b']);
});

test('do not present an incomplete listing as a finished scan', async () => {
  let page = 0;
  const ctx = library(async () => ({account: 'first', cursor: String(++page), items: []}));
  await assert.rejects(list(ctx, 1), /page limit/);
});

for (const origin of ['http://127.0.0.1:8766', 'chrome-extension://abc']) {
  test(`return to the originating tab and its current window for ${origin}`, async () => {
    const ctx = library();
    const calls = [];
    ctx.chrome.tabs = {
      get: async id => ({ id, url: origin + '/review/index.html' }),
      update: async (id, options) => {
        calls.push([id, options.active]);
        return { windowId: 42 };
      },
    };
    ctx.chrome.windows = {update: async (id, options) => calls.push([id, options.focused])};
    const id = await ctx.reviewTabId({tab: {id: 7}});
    assert.equal(await ctx.returnToReview(id, origin), true);
    assert.deepEqual(calls, [[7, true], [42, true]]);
  });
}

test('do not activate a closed or navigated tab', async () => {
  const ctx = library();
  let activated = false;
  ctx.chrome.tabs = {
    get: async () => ({url: 'https://example.com/review/'}),
    update: async () => { activated = true; },
  };
  assert.equal(await ctx.returnToReview(2, 'http://localhost:8766'), false);
  ctx.chrome.tabs.get = async () => { throw new Error('closed'); };
  assert.equal(await ctx.returnToReview(2, 'http://localhost:8766'), false);
  assert.equal(activated, false);
});

test('retry a Google sign-in redirect once without following it', async () => {
  const ctx = library();
  ctx.chrome.permissions = { contains: async () => true };
  Object.assign(ctx, { AbortSignal, Blob });
  const asset = { url: 'https://lh3.google.com/pwu/example' };
  for (const signedIn of [true, false]) {
    const requests = [];
    ctx.fetch = async (url, {credentials, redirect}) => {
      requests.push([url, credentials, redirect]);
      if (signedIn && credentials === 'include') {
        return new Response(new Uint8Array([1]), { headers: {'Content-Type': 'image/jpeg'} });
      }
      return { type: 'opaqueredirect' };
    };
    const result = await ctx.downloadPickerAsset(asset, new AbortController().signal);
    assert.deepEqual(requests, [[asset.url, 'omit', 'manual'], [asset.url, 'include', 'manual']]);
    if (signedIn) assert.equal(result.blob.size, 1);
    else assert.match(result.skipped, /signed in/);
  }
});
