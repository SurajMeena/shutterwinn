"""Small, reproducible exact/near match and ranking controls without user data."""
import tempfile
from pathlib import Path

from benchmark import ROOT, browser, compare, cull


def run():
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        for name in ['files','previews']:
            (folder/name).mkdir()
        lake = (ROOT/'src/lake.jpg').read_bytes()
        # Distinct bytes but identical decoded pixels, plus an unrelated PNG.
        inputs = {'one.jpg':lake, 'two.jpg':lake, 'three.jpg':lake+b'control',
                  'logo.png':(ROOT/'public/logo512.png').read_bytes()}
        paths, meta = [], []
        for name, data in inputs.items():
            path = folder/name
            path.write_bytes(data)
            paths.append(path)
            meta.append(dict(name=name, pickerId=name, date=''))
        records = [cull.inspect(folder,path,item) for path,item in zip(paths,meta)]
        units = cull.review_units(records, [])
        expected = cull.grouped(units, False, folder/'previews', similarity='near-identical')
        cull.rank_keepers(units, expected, False, lambda *args, **kwargs:None)
        assert {g['type'] for g in expected} >= {'Exact byte matches','Near duplicates'}
        result = browser(ROOT/'dist/standalone.zip',paths,meta,'near-identical')
        assert not result['skipped']
        assert compare({'groups':expected},result)
        assert [u['id'] for u in cull.ordered(units)] == [u['id'] for u in cull.ordered(result['units'])]
        print('Exact, near, unrelated and quality order controls passed')


if __name__ == '__main__':
    run()
