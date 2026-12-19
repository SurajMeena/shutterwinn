"""Compare a saved Picker scan against the packaged worker, without sending photos off-device."""
import json
from zipfile import ZipFile
import sys
import tempfile
import time
from collections import Counter
from itertools import combinations
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'culling'))
import cull
from cull_edge_review import edge_review


def browser(archive, paths, metadata, preset):
    with tempfile.TemporaryDirectory() as tmp, sync_playwright() as pw:
        ext = Path(tmp)/'extension'
        with ZipFile(archive) as source:
            source.extractall(ext)
        ctx = pw.chromium.launch_persistent_context(Path(tmp)/'profile', channel='chromium', headless=True,
            args=['--disable-extensions-except='+str(ext), '--load-extension='+str(ext)])
        worker = ctx.service_workers[0] if ctx.service_workers else ctx.wait_for_event('serviceworker', timeout=15000)
        page = ctx.new_page()
        ctx.set_offline(True)
        page.route('https://**/*', lambda route: route.abort())
        page.goto(worker.url.replace('background.js', 'popup.html'))
        page.evaluate("document.body.innerHTML='<input type=file multiple>'")
        page.locator('input').set_input_files(paths)
        page.on('console', lambda msg: print(round(time.monotonic()-start,2),msg.text, flush=True) if msg.text.startswith('Inspected') else None)
        start = time.monotonic()
        result = page.evaluate("""([metadata,similarity]) => new Promise((resolve,reject)=>{
          const w = new Worker('engine/worker.mjs',{type:'module'});
          w.onerror = e => reject(Error(e.message));
          w.onmessage = ({data}) => {
            if(data.stage && (data.done===0 || data.done===data.total))console.log('Inspected',data.stage,data.done);
            if(!data.stage && data.done && (data.done % 10===0 || data.total===data.done))console.log('Inspected', data.done);
            if(data.error) reject(Error(data.error));
            if(data.manifest) resolve(data.manifest);
          };
          w.postMessage({files:Array.from(document.querySelector('input').files),metadata,similarity,rankOnly:false});
        })""", [metadata,preset])
        print('Worker seconds', round(time.monotonic()-start,2), flush=True)
        ctx.close()
        return result


def compare(a,b):
    def mapping(m):
        return {tuple(sorted(g['members'])): (g['type'],g['members'][0]) for g in m['groups'] if len(g['members'])>1}
    def pairs(groups):
        return {pair for group in groups for pair in combinations(group,2)}
    x,y = mapping(a),mapping(b)
    common = x.keys() & y.keys()
    print('Groups',len(x),len(y),'identical membership',len(common),
          'identical type',sum(x[k][0]==y[k][0] for k in common),
          'same first choice',sum(x[k][1]==y[k][1] for k in common))
    print('Pairs',len(pairs(x)),len(pairs(y)),'lost',len(pairs(x)-pairs(y)),'added',len(pairs(y)-pairs(x)))
    print('Types',dict(Counter(t for t,_ in y.values())))
    def order(m):
        return sorted((g['type'],tuple(g['members'])) for g in m['groups'])
    return x == y and order(a) == order(b)


def load_batch(path):
    saved=json.loads(path.read_text())
    if not saved['units'] or any(len(u['files']) != 1 or 'pickerId' not in (u['files'][0]['cloud'] or {})
                                 for u in saved['units']):
        raise ValueError('Select a nonempty saved Picker batch with one file per review unit.')
    files=[u['files'][0] for u in saved['units']]
    paths=[Path(f['path']).absolute() for f in files]
    meta=[{k:f['cloud'][k] for k in ('date','name','pickerId')} for f in files]
    preset=saved.get('similarity','similar-shots')
    return saved, files, paths, meta, preset


def native(files, paths, meta, preset):
    with tempfile.TemporaryDirectory() as tmp:
        batch=Path(tmp)
        for d in ['files','previews']:
            (batch/d).mkdir()
        start=time.monotonic()
        records=[cull.inspect(batch,p,m) for p,m in zip(paths,meta)]
        assert [f['sha'] for f in records]==[f['sha'] for f in files]
        units=cull.review_units(records,[])
        groups=cull.grouped(units,False,batch/'previews',similarity=preset)
        noop=lambda *a,**kw:None
        if preset=='same-scene':
            groups,status=edge_review(batch,units,groups,{},None,noop,use_model=False)
            assert status['status']=='complete'
        cull.rank_keepers(units,groups,False,noop)
        print('Native seconds',round(time.monotonic()-start,2),flush=True)
    return records, groups


def benchmark(path):
    saved, files, paths, meta, preset = load_batch(path)
    print('Photos',len(files),preset,flush=True)
    records, groups = native(files, paths, meta, preset)
    actual=browser(ROOT/'dist/standalone.zip',paths,meta,preset)
    lookup={u['primary']:u['files'][0] for u in actual['units']}
    print('Equal measurements', {k:sum(f[k]==lookup.get(f['id'],{}).get(k) for f in records)
                                 for k in ['sha','phash','focus','clipping']},'skipped',len(actual['skipped']))
    print('Native without optional models vs browser')
    core=compare(dict(groups=groups),actual)
    print('Saved full workflow vs browser')
    full=compare(saved,actual)
    equal = all(f[k] == lookup.get(f['id'],{}).get(k) for k in ['sha','phash','focus','clipping'] for f in records)
    return equal and not saved['skipped'] and core and full and not actual['skipped'] and not saved.get('localFaceAnalysis') and not saved.get('aiReview')


if __name__=='__main__':
    sys.exit(0 if benchmark(Path(sys.argv[1])) else 1)
