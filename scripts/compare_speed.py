"""Run one build at a time and compare normalized, non-identifying output digests."""
import argparse
import hashlib
import json
from pathlib import Path
from benchmark import browser, load_batch, native, compare


def fingerprint(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('manifest', type=Path)
    parser.add_argument('archive', type=Path)
    parser.add_argument('--reference', required=True, type=Path)
    parser.add_argument('--native', action='store_true', help='Also time the desktop core and compare groups')
    args = parser.parse_args()
    saved, files, paths, metadata, preset = load_batch(args.manifest)
    result = browser(args.archive, paths, metadata, preset)
    if args.native:
        _, groups = native(files, paths, metadata, preset)
        print('Desktop core vs extension')
        compare({'groups': groups}, result)
        print('Saved full scan vs extension')
        compare(saved, result)
    for unit in result['units']:
        for item in unit['files']:
            item.pop('stamp', None)
    assert not result['skipped']
    assert sorted(f['sha'] for f in files) == sorted(u['files'][0]['sha'] for u in result['units'])
    checks = {key:fingerprint(value) for key,value in result.items()}
    if args.reference.exists():
        expected = json.loads(args.reference.read_text())
        changed = [k for k in checks.keys() | expected.keys() if checks.get(k) != expected.get(k)]
        if changed:
            raise SystemExit('Regression: changed ' + ', '.join(changed))
        print('All normalized outputs identical')
    else:
        args.reference.write_text(json.dumps(checks))
        print('Stored reference digests')


if __name__ == '__main__':
    main()
