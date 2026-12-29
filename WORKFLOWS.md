# Photo culling

Run `./start.sh` from the ShutterWinn folder and open <http://127.0.0.1:8766/review/>. Choose **Local folder** or **Google Photos**. To order a set you already picked by estimated sharpness and resolution, choose **Scan options → Scan mode → Sort by quality**. **Duplicate Finder** uses the same review queue and starts with near-identical matching.

Saved review decisions, previews, and Picker downloads live under `work/culling/`. Local source photos remain in the folder you selected. Open earlier reviews from **Saved batches**.

Rebuild the React interface with `npm run build:culling` after editing it. The standalone server runs from `culling/server.py` and serves both the interface and the culling API.

The default queue shows matches and flagged photos. Use **Show → Ungrouped photos** for individual photos outside those results.

## Optional model and RAW support

Install `rawpy` in the culling Python environment for DNG, CR3, NEF and ARW decoding. Install `opencv-python-headless` in the same environment to add keypoint verification for potential burst groups and detect matching scenes at different zoom levels. Camera support depends on the bundled LibRaw version. RAW review uses embedded previews when available. When a RAW and JPEG share a stem, capture time and camera metadata, the analyzer keeps the two together. Ambiguous companions are flagged.

For **Similar shots** or **Same scene**, open **Scan options → Uncertain matches**. You can also preview new groupings from **Similarity settings** on a saved batch. Choose Off, Local AI (DINOv2), Claude (Haiku 4.5) or OpenAI (GPT-5.4 mini). Only Off and Local AI can be saved as defaults. Near-identical, Sort by quality and the standalone browser edition skip this option.

The first pass runs locally. Among remaining ungrouped photos, ShutterWinn considers pairs taken within 45 seconds, with no conflicting camera metadata. It checks up to four pairs per photo and 192 per batch for geometric overlap. Same scene with AI off uses overlap alone. With AI enabled, the selected model compares overlapping regions. Only positive matches produce **AI suggestions** for you to verify. This check never chooses keepers or moves files.

For cloud checks, enter the selected provider’s API key. Each scan or preview can send up to 12 requests, starting with the closest capture times. Each request includes instructions and two re-encoded JPEG crops up to 768 pixels per side. The crops may show faces or most of the scene. File names, paths, EXIF, face vectors and review decisions are excluded. Provider charges and data policies apply. Previewing again can incur new charges. Applying the preview uses its saved result. Provider failures leave standard matches available.

ShutterWinn keeps keys in memory only. Pending keys expire after an hour or on server restart. Enter the key again to recheck a batch. Best of me, smile and eye measurements, face matching, quality ranking and Smart picks remain local regardless of the provider.

Install torch, torchvision, Pillow and transformers in code/.venv for optional AI. The local helper uses its cached DINOv2 checkpoint when available. To use another compatible DINOv2 checkpoint with safetensors weights and an image processor configuration, enter its local folder before scanning or set `SHUTTERWINN_DINO_MODEL`. This pass runs offline, with GPU acceleration when available. If the model cannot run, standard results remain available. When the Facet checkout in `work/.facet` has its face models on disk, ShutterWinn also offers local face observations and face crops.

Use **Review status** in the queue alongside the match type to find pending, partial, complete, and flagged reviews. Browse **Ungrouped photos** separately. They have no pending decisions and are excluded from batch Trash.

Select **Near-identical**, **Similar shots**, or **Same scene** before scanning. **Similar shots** is the app default. On a saved matching batch, open **Similarity settings** to preview added and removed groups before applying a preset. **Use as my default** saves the choice on this installation. **Correct groups** lets you find photos by filename and either group them together or keep them separate. Saved photo decisions stay attached to their photos.

## Google Photos Trash

Load the unpacked `shutterwinn-extension` extension from `chrome://extensions`, or click **Reload** if it is installed. Choose **Google Photos** and grant library and download permissions when prompted. Click **Select photos in Google Photos**, check photos and click **Import** on the floating bar. **By year** and **Date range** scan up to 500 matching photos. ShutterWinn downloads up to four full-size images at a time and tracks their library IDs for Trash. Follow the import and scan progress in the local app.

Mark your discards, open **Review Google Photos Trash**, and choose **Move selected to Trash**. The extension uses the saved IDs and verifies the account used for the import. Restore moved photos from Google Photos Trash. Older Picker batches without saved library IDs remain available for review and export.

If Chrome blocks access, open **Google Photos Deleter** from the Extensions menu and choose **Enable Google Photos access**. If Google Photos opens a sign-in page, sign in in the same Chrome profile and leave your library open while retrying.

## Local Trash pilot

Set `SHUTTERWINN_LOCAL_TRASH=1` when starting ShutterWinn to test macOS Trash and restoration with disposable photos. The pilot requires the macOS Swift toolchain. Use **macOS Trash** to review the exact list and **Restore** to inspect prior attempts, restore items, or choose another folder when the original location conflicts.

The local `portrait-detail-v1` keeper profile gives extra weight to clearly sharper eye detail, corroborated open eyes, and room around faces when the same number of faces is detected across a group. It uses the normal ranking when those measurements are unavailable. Set `keeperRanking` in the local `work/similarity-settings.json` to enable it for new scans. Existing saved decisions and original rankings remain available.

## Smart picks and Best of me

Open a set of similar photos. Balanced keeps the original review order. Technical quality compares detail and clipping. Customize lets you weight the available measurements from zero to five. The settings change the review order and suggestions only. Keep and Undo work as before.

With local Facet analysis, Best smile favors visible smiles and Everyone favors open eyes and more detected faces. For Best of me, choose a reference frame, select one or more faces, then choose Find best shots. Click any face crop in the ranked strip to see the full photo. Frames without confident matches for every selected person stay in the regular filmstrip. Verify matches before keeping, especially with small, turned or partially covered faces.

Matching runs on the local helper using the batch previews. It returns face indices and discards the recognition vectors. Use across this batch reuses the reference as you navigate groups in this tab. Changing modes, leaving the batch or reloading clears the reference. The scan saves face locations, expression and detail measurements with the batch.

Face features require the Facet checkout and its venv under `work/.facet` (or `SHUTTERWINN_FACET_DIR`) with `face_detection_yunet_2023mar.onnx`, `face_recognition_sface_2021dec.onnx` and `face_landmarker.task` in `pretrained_models/`. Scan older sets again to include per-face smiles and detail. Exact copies and single photos skip Smart picks. The standalone browser edition has no local face analysis.
