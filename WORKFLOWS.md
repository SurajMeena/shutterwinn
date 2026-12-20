# Photo culling

Run `./start.sh` from the ShutterWinn folder and open <http://127.0.0.1:8765/review/>. Choose **Local folder** or **Google Photos**. To order a set you already picked by estimated sharpness and resolution, choose **Scan options → Scan mode → Sort by quality**. **Duplicate Finder** uses the same review queue and starts with near-identical matching.

Saved review decisions, previews, and Picker downloads live under `work/culling/`. Local source photos remain in the folder you selected. Open earlier reviews from **Saved batches**.

Rebuild the React interface with `npm run build:culling` after editing it. The standalone server runs from `culling/server.py` and serves both the interface and the culling API.

The default queue shows matches and flagged photos. Use **Show → Ungrouped photos** for individual photos outside those results.

## Optional model and RAW support

Install `rawpy` in the culling Python environment for DNG, CR3, NEF and ARW decoding. Install `opencv-python-headless` in the same environment to add keypoint verification for potential burst groups and detect matching scenes at different zoom levels. Camera support depends on the bundled LibRaw version. RAW review uses embedded previews when available. When a RAW and JPEG share a stem, capture time and camera metadata, the analyzer keeps the two together. Ambiguous companions are flagged.

Enable **Local AI for uncertain matches** before scanning. ShutterWinn runs the standard scan first, then checks nearby ungrouped photos for overlapping image features and compares the matched areas with a local model. These groups appear under **AI suggestions**. Keep proposes the remaining photos for discard across all group types. Existing keepers stay marked Keep. Check the proposed discards before confirming Trash.

Install torch, torchvision, Pillow and transformers in code/.venv for optional AI. The local helper uses its cached DINOv2 checkpoint when available. To use another compatible DINOv2 checkpoint with safetensors weights and an image processor configuration, enter its local folder before scanning or set `SHUTTERWINN_DINO_MODEL`. This pass runs offline, with GPU acceleration when available. If the model cannot run, standard results remain available. When the Facet checkout in `work/.facet` has its face models on disk, ShutterWinn also offers local face observations and face crops.

Use **Review status** in the queue alongside the match type to find pending, partial, complete, and flagged reviews. Browse **Ungrouped photos** separately. They have no pending decisions and are excluded from batch Trash.

Select **Near-identical**, **Similar shots**, or **Same scene** before scanning. **Similar shots** is the app default. On a saved matching batch, open **Similarity settings** to preview added and removed groups before applying a preset. **Use as my default** saves the choice on this installation. **Correct groups** lets you find photos by filename and either group them together or keep them separate. Saved photo decisions stay attached to their photos.

## Google Photos Trash

Load the unpacked `extension_test` extension from `chrome://extensions`, or click **Reload** if it is installed. Choose **Google Photos** and pick a **Scan scope**: **Select photos** *(default)* opens your signed-in Google Photos tab with a floating bar where you check photos in your timeline, an album, or search and click **Import**; **Full library**, **By year**, and **Date range** scan up to 500 matching photos. ShutterWinn downloads up to four full-size images at a time and tracks their library IDs for Trash. Follow the import and scan progress in the local app.

Mark your discards, open **Review Google Photos Trash**, and choose **Move selected to Trash**. The extension uses the saved IDs and verifies the account used for the import. Restore moved photos from Google Photos Trash. Older Picker batches without saved library IDs remain available for review and export.

If Chrome blocks access, open **Google Photos Deleter** from the Extensions menu and choose **Enable Google Photos access**. If Google Photos opens a sign-in page, sign in in the same Chrome profile and leave your library open while retrying.

## Local Trash pilot

Set `SHUTTERWINN_LOCAL_TRASH=1` when starting ShutterWinn to test macOS Trash and restoration with disposable photos. The pilot requires the macOS Swift toolchain. Use **macOS Trash** to review the exact list and **Restore** to inspect prior attempts, restore items, or choose another folder when the original location conflicts.

The local `portrait-detail-v1` keeper profile gives extra weight to clearly sharper eye detail, corroborated open eyes, and room around faces when the same number of faces is detected across a group. It uses the normal ranking when those measurements are unavailable. Set `keeperRanking` in the local `work/similarity-settings.json` to enable it for new scans. Existing saved decisions and original rankings remain available.
