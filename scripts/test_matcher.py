"""Exercise the packaged SIMD matcher and OpenCV fallback in the same worker."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
with TemporaryDirectory() as tmp, sync_playwright() as pw:
    ext = Path(tmp)/'extension'
    with ZipFile(root/'dist/standalone.zip') as archive:
        archive.extractall(ext)
    test = ext/'engine/worker.mjs'
    source = test.read_text().split('  return py;')[0]
    test.write_text(source + """
  py.runPython(`
assert sift_match
rng = np.random.default_rng(42)
for n,m in [(2,3),(200,300),(1500,1300),(3500,3500)]:
    left = rng.integers(0, 180, (n,128)).astype(np.float32)
    right = rng.integers(0, 180, (m,128)).astype(np.float32)
    right[:n//2] = left[:n//2]
    right[-1] = right[0]
    left[-1] = left[0]
    matcher = cv2.BFMatcher(cv2.NORM_L2)
    for mutual,ratio in [(False,.72),(True,.78)]:
        def indices(fn):
            return [(x.queryIdx, x.trainIdx) for x in fn(matcher,left,right,ratio,mutual)]
        actual = indices(accelerated_matches)
        if n <= 200:
            assert actual == indices(original_matches)
        else:
            assert len(actual) == n//2-1

# The ratio test is strict. Include inputs exactly on and around its boundary.
for ratio, limit in [(.72,72),(.78,78)]:
    for delta in (-1,0,1):
        left = np.zeros((2,128), np.float32)
        left[1] = 255
        right = left.copy()
        right[1] = 0
        right[:,0] = [limit+delta, 100]
        for mutual in (True,False):
            assert indices(original_matches) == indices(accelerated_matches)
        right[0,1] = .5
        assert indices(original_matches) == indices(accelerated_matches)
# Byte-valued ORB features always stay on the Hamming path.
left = rng.integers(0,256,(32,32),dtype=np.uint8)
right = left.copy()
matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
ratio, mutual = .72, False
assert indices(accelerated_matches) == indices(original_matches)
`);
  postMessage('passed');
}
self.onmessage = () => engine().catch(e => postMessage(String(e)));
""")
    ctx = pw.chromium.launch_persistent_context(Path(tmp)/'profile', channel='chromium', headless=True,
        args=['--disable-extensions-except='+str(ext),'--load-extension='+str(ext)])
    ctx.set_offline(True)
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    page = ctx.new_page()
    page.goto(worker.url.replace('background.js','popup.html'))
    result = page.evaluate("""()=>new Promise(resolve=>{
        const w=new Worker('engine/worker.mjs',{type:'module'});
        w.onerror=e=>resolve(e.message);
        w.onmessage=e=>resolve(e.data);
        w.postMessage({});
    })""")
    ctx.close()
    assert result == 'passed', result
    print('SIFT matcher checks passed')
