"""Exercise the packaged extension against a synthetic selection, without Google traffic."""
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
fixture = """<script>window.WIZ_global_data = {
    oPEP7c:'fixture@example.invalid', eptZe:'/_/PhotosUi', SNlM0e:'test', FdrFJe:'test', cfb2h:'test'
}</script><div><a href="/photo/sample"></a><div role="checkbox" aria-checked="true"></div></div>"""


def intercept(route):
    url = route.request.url
    if url == 'https://photos.google.com/':
        route.fulfill(content_type='text/html', body=fixture)
    elif url == 'http://127.0.0.1:8765/review/':
        route.fulfill(content_type='text/html', body='<title>Review</title>')
    else:
        route.abort()


with TemporaryDirectory() as tmp, sync_playwright() as pw:
    with ZipFile(root / 'public/shutterwinn-extension.zip') as archive:
        archive.extractall(tmp)
    ext = Path(tmp) / 'shutterwinn-extension'
    ctx = pw.chromium.launch_persistent_context(Path(tmp) / 'profile', channel='chromium', headless=True,
        args=[f'--disable-extensions-except={ext}', f'--load-extension={ext}'])
    ctx.set_default_timeout(8000)
    ctx.route('**/*', intercept)
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    # Simulate already granted download permissions in this isolated fixture.
    # All network requests are intercepted and no account is signed in.
    worker.evaluate("""() => {
        const contains = chrome.permissions.contains.bind(chrome.permissions);
        chrome.permissions.contains = options => contains({
            origins: options.origins.filter(origin => !chrome.runtime.getManifest().optional_host_permissions.includes(origin))
        });
    }""")
    extension_id = worker.url.split('/')[2]
    photos = ctx.new_page()
    photos.goto('https://photos.google.com/')
    for address in ['http://127.0.0.1:8765/review/', worker.url.replace('background.js', 'review/index.html')]:
        review = ctx.new_page()
        review.goto(address)
        review.evaluate("""id => {
          const info = {name:'shutterwinn-library'};
          const port = location.protocol === 'http:' ? chrome.runtime.connect(id, info) : chrome.runtime.connect(info);
          window.testPort = port;
          port.onMessage.addListener(msg => {
            if (msg.type === 'pickerSelection') window.selection = msg.keys;
          });
          port.postMessage({action:'selectInPage', limit:500});
        }""", extension_id)
        photos.locator('#sw-import').click()
        review.wait_for_function('window.selection?.[0] === "sample"')
        assert worker.evaluate('async () => (await chrome.tabs.query({active:true, lastFocusedWindow:true}))[0].url') == address
        review.evaluate('window.testPort.disconnect()')
        review.close()
        print('Verified Import returns to', address)
    ctx.close()
