"""End-to-end smoke test against the unpacked standalone ZIP with no server."""
import shutil
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
with TemporaryDirectory() as tmp, sync_playwright() as pw:
    folder = Path(tmp)
    ext = folder / 'extension'
    with ZipFile(root/'dist/standalone.zip') as archive:
        archive.extractall(ext)
    files = [shutil.copy(root/'src/lake.jpg', folder/(letter+'.jpg')) for letter in 'ab']
    ctx = pw.chromium.launch_persistent_context(folder/'profile',channel='chromium',headless=True,
        args=['--disable-extensions-except='+str(ext),'--load-extension='+str(ext)])
    ctx.set_default_timeout(30000)
    ctx.set_offline(True)
    requests = []
    ctx.on('request', lambda req: requests.append(req.url) if req.url.startswith('http') else None)
    worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker')
    popup = ctx.new_page()
    popup.goto(worker.url.replace('background.js','popup.html'))
    popup.get_by_text('Experimental · Scans are slower').wait_for()
    with ctx.expect_page() as info:
        popup.get_by_text('Open app').click()
    page = info.value
    page.on('pageerror',lambda e:print(str(e),flush=True))
    page.on('console',lambda msg:print(msg.text[:200],flush=True) if msg.type=='error' else None)
    def button(name):
        return page.get_by_role('button', name=name, exact=True)
    try:
        button('Duplicate Finder').click()
        page.get_by_text('ShutterWinn · Experimental').wait_for()
        page.get_by_text('Scans are slower than in the Python edition').wait_for()
        page.locator('input[accept]').set_input_files(files)
        button('Analyze photos').click()
        button('Keep a.jpg').click()
        page.wait_for_selector('button[aria-label="Propose discard b.jpg"][aria-pressed=true]')
        page.wait_for_function('document.querySelector(".cull-panel img").naturalWidth > 0')
        button('Undo').click()
        page.wait_for_selector('button[aria-label="Keep a.jpg"][aria-pressed=false]')
        button('Keep b.jpg').click()
        page.wait_for_selector('button[aria-label="Keep b.jpg"][aria-pressed=true]')
        page.reload()
        page.wait_for_selector('button[aria-label="Keep b.jpg"][aria-pressed=true]')
        with page.expect_download():
            button('Export decisions').click()
        page.once('dialog',lambda dialog:dialog.accept())
        button('Forget batch').click()
        button('Analyze photos').wait_for()
        assert not requests, requests
        print('Offline extension scan, previews, decisions, Undo, persistence, export and cleanup passed')
    except Exception:
        print(page.locator('body').inner_text()[:550])
        raise
    finally:
        ctx.close()
