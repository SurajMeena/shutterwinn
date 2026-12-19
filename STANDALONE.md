# ShutterWinn Standalone (Experimental)

For everyday use, choose the [Python server and bundled Chrome extension](README.md#quick-start). This extension-only build scans more slowly and can produce different groups. On one 78-photo batch the browser worker took 95 seconds compared with 21 seconds for the native Python core. Timing varies by device and library.

## Try it alongside ShutterWinn

Extract `dist/standalone.zip` into its own folder. In Chrome, open `chrome://extensions`, turn on Developer mode, choose **Load unpacked**, and select the folder containing manifest.json. Choose **Open app** in the popup. Look for **ShutterWinn · Experimental**. Keep the original extension and local helper installed for your existing reviews.

This package needs no local service, credentials file, or separately installed runtime. Chrome runs an embedded Python runtime compiled to WebAssembly. All executable dependencies are bundled. A worker runs the shared matching code, including SHA-256, DCT perceptual hashing, aligned comparisons, OpenCV scene checks, and sharpness ranking. Local scans work offline.

Select files or a folder containing JPEG or PNG photos. Start with a small batch. A scan can take several minutes. Keep the review tab open. The extension stores image copies, previews and decisions in this browser profile. **Forget batch** clears the saved review without touching the originals. Export decisions before clearing storage or removing the extension. Reviews are separate from the desktop edition.

The experimental Google Photos option imports a specified number of recent photos from the signed-in Chrome library. It needs network access, Google Photos site permissions and a signed-in account. It does not offer the desktop Picker selection flow. Check the account before importing. This flow has not been verified against a live account.

## Limits

- Keep proposes other photos for discard. Undo reverses the group decision. The standalone edition has no Trash operation.
- Use the desktop edition for DINOv2, face and eye scoring, RAW and HEIF, manual grouping corrections, native crop mode, AI packets and Trash. The extension supports linked fine-detail comparison of decoded images.
- A missing match or changed keeper can affect the entire group. Do not assume identical results. Keep the desktop edition as the reference.
- This is a development build. Review third-party redistribution notices and Chrome Web Store requirements before distribution.

## Build and verify

Use the developer environment from README.md. The standalone build downloads the pinned Pyodide runtime and wheels on first use and checks their SHA-256 digests before packaging. The cache stays outside version control. The original extension and desktop build remain separate.

```sh
npm ci
npm run build:standalone
culling/.venv/bin/python -m pip install playwright
culling/.venv/bin/python -m playwright install chromium
culling/.venv/bin/python scripts/test_matcher.py
culling/.venv/bin/python scripts/test_standalone.py
culling/.venv/bin/python scripts/benchmark_controls.py
culling/.venv/bin/python scripts/benchmark.py work/culling/BATCH_ID/manifest.json
```

Use a saved Picker batch with intact original file paths, one image per unit, and the same-scene preset. The benchmark checks input hashes, reads the same files in both engines, and passes matching capture dates and identifiers to both. It compares the current native core with optional models off, then compares against the saved full scan. It prints aggregate results, with no upload or original-file changes. The native run is serial. Browser time includes worker initialization. Both timings exclude the UI, network imports and saving decisions.

An exit code of 1 blocks replacing the desktop workflow. The comparison checks group types, complete member order, measurements, skipped files and missing model capabilities. A successful single batch alone cannot establish parity across a library. Also test different cameras, formats, near duplicates, portraits and bursts before changing defaults.

## Optimized build results

The original and optimized extension ran sequentially on the same 78 JPEGs in separate offline Chromium profiles. All 15 multi-photo groups, 53 grouped pairs, keeper rankings, flags, and measurements matched the earlier extension. Both runs inspected every file and skipped none.

| Stage | Original | Optimized |
| --- | ---: | ---: |
| Startup and inspection | 27.60 s | 36.02 s |
| Pair comparisons | 25.31 s | 16.83 s |
| Overlapping scene checks | 166.19 s | 42.12 s |
| Total worker time | 219.17 s | 95.04 s |

The worker finished 2.31× faster overall. These are individual runs, and the inspection phase varied. Smaller batches without scene checks may see less benefit. The serial native core took 21.26 seconds. As before, it shared 52 of 53 grouped pairs with the extension. The saved full workflow shared 49 of its 51 grouped pairs. Keep the desktop edition for full functionality.

## Repeat the speed comparison

Keep a copy of the earlier ZIP as `previous.zip`. Use a fresh reference filename for each dataset. Use the same machine, one browser at a time, with other heavy jobs paused.

```sh
manifest=work/culling/BATCH_ID/manifest.json
culling/.venv/bin/python scripts/compare_speed.py "$manifest" previous.zip --reference .cache/before.json
culling/.venv/bin/python scripts/compare_speed.py "$manifest" dist/standalone.zip --reference .cache/before.json --native
```

The first run stores digests for the reference output. The second checks the full returned manifest, including ordered members, group labels and reasons, image measurements and skipped files. Temporary filesystem stamps are excluded. It also runs the native analyzer with optional models disabled. This distinguishes a regression relative to the previous extension from pre-existing differences with desktop.

The standalone matcher computes SIFT descriptor distances with WebAssembly SIMD. Both directions share one distance calculation. The comparison still examines every candidate and retains the OpenCV ratio thresholds and tie order. The original matcher handles unsupported descriptors and browsers without SIMD. When no model consumes aligned image crops, the same-scene pass stops after geometric verification.

## Initial benchmark — keep the desktop edition

On one saved same-scene Picker batch of 78 JPEGs, all 78 inputs matched by SHA-256. No images were skipped. After switching JPEG decoding to Chromium, perceptual hashes, focus, and clipping measurements matched the fresh native run on all 78 images. The first WebAssembly-only decoding pass matched 75, 20, and 63 respectively.

| Comparison | Reference | Standalone | Common |
| --- | ---: | ---: | ---: |
| Multi-photo groups, native core | 15 | 15 | 14 |
| Grouped photo pairs, native core | 53 | 53 | 52 |
| Multi-photo groups, saved full scan | 13 | 15 | 11 |
| Grouped photo pairs, saved full scan | 51 | 53 | 49 |

The common group count requires exactly the same members. The top-ranked frame agreed in every common group. Only 5 of 11 common groups had the same label as the saved full scan. Pairs count unique unordered pairs within multi-photo groups. The saved scan used AI and face processing. Its output is a reference, not manually labeled ground truth.

The timed native core took 27.49 seconds and the offline worker took 400.14 seconds on this run. Timings include different runtime startup costs and may reflect competing work on the machine. The comparison uses the same original bytes and Picker metadata in both engines. It does not measure live import or user approval of recommendations.

The small four-file control set passed exact and near matches, unrelated-image separation and overall quality order. The real batch failed the replacement gate. Investigate scene verification and missing model support before reconsidering retirement.
