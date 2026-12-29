# ShutterWinn

Compare photos side by side, choose keepers, and review proposed discards on your own computer. **Duplicate Finder** uses the same review queue and starts with near-identical matching. Only groups marked **Exact byte matches** have matching file hashes.

## Quick start

The [release ZIP](https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip) includes the Python server, built interface and optional Chrome extension. You only need Node.js if you build from source.

1. Install [Python 3.12+](https://www.python.org/downloads/) with venv support on macOS, Linux or Ubuntu under WSL. Extract `shutterwinn.zip` and open the folder containing `start.sh`.
2. On macOS, double-click **ShutterWinn.command**. On Linux or Ubuntu under WSL, or if Finder blocks the launcher, open a terminal in the extracted folder and run `bash start.sh`.
3. The first run downloads the required packages into a private environment and opens [ShutterWinn](http://127.0.0.1:8766/review/). Choose a folder of sample photos to start. Local review needs no Chrome extension or Google account.

Keep the terminal open. Press Ctrl+C to stop, then use the same launcher next time. Set `SHUTTERWINN_OPEN=0` to skip opening the browser. Saved reviews and imports live in `work/`. Back up that folder before updating.

**Keep** proposes all other photos in the current group for discard, preserving existing keepers. Use **Undo** to reverse the group decision. Moving files to Trash requires separate review and confirmation.

**Local by default.** When you scan a local folder with Off or Local AI, ShutterWinn processes photos on your computer and sends no scan data to external servers. The local server runs on your own computer. Google Photos imports and Google Trash actions communicate with Google.

**Uncertain matches** in Scan options can use Local AI, Claude or OpenAI. To send previews to OpenAI or Claude, you must select that provider, supply its API key and start a scan or preview. Cloud checks send up to 12 pairs of cropped previews to the selected provider and may incur API charges. See [AI settings and privacy](WORKFLOWS.md#optional-model-and-raw-support).

## Local folders and batch limits

A scan supports up to 500 review items. A matched RAW and JPEG pair counts as one local item. Google Photos and the experimental browser edition accept up to 500 photos per batch.

On Ubuntu under WSL, **Choose folder** opens a Windows folder dialog using Windows PowerShell. If Windows interoperability is disabled, paste the Linux path directly, for example `/mnt/c/Users/you/Pictures`. You can also paste a Windows drive path such as `C:\Users\you\Pictures` when `wslpath` is available. On desktop Linux the picker uses Zenity or KDialog when available. Local Trash remains macOS-only.

## Google Photos (optional, experimental)

No Google Cloud project, OAuth setup, or `credentials.json` is required. Google Photos works through your signed-in Chrome session and the bundled extension. The integration remains experimental because it relies on undocumented Google Photos web behavior.

1. Open the local site in Chrome and select **Google Photos**. If ShutterWinn detects no extension, the setup guide appears. Copy `chrome://extensions` into a new tab, enable **Developer mode**, choose **Load unpacked** and select the extracted `shutterwinn-extension` folder. If you downloaded the extension separately, extract it and select the folder containing `manifest.json`.
2. Return to ShutterWinn. It checks the connection automatically. If needed, click **Check connection** or reload the page. Sign in to Google Photos in the same Chrome profile and click **Enable Google Photos access** when prompted. Chrome asks for library and full-size download access before you select photos.
3. Click **Select photos in Google Photos**. Check photos in your timeline, an album, or search, then click **Import** on the floating ShutterWinn bar. Chrome returns to the original tab. You can also scan by date instead of selecting individual photos.
   - **By year** — scans up to 500 photos from a chosen year.
   - **Date range** — scans up to 500 photos within a chosen date range.
4. Review the imported full-size photos. Confirm the account and every proposed discard before using Trash. Back up important originals first.

With the server running, **ShutterWinn → Open app** in Chrome opens the same batches. The Full library option was removed in v0.4.0. Use **Choose manually** to switch back from a date filter.

The extension reads your signed-in Google Photos web session for selection, scoped listing, full-size imports, and Trash. These operations depend on undocumented Google behavior and can stop working. The extension accepts connections only from the local review origins. Never share your working directory or an archive of your whole checkout.

## Review a group

- Click outside **Review settings** or **Options**, or press Escape, to close the panel.
- After zooming in, click **Reset zoom** to fit every photo in the group and clear any panning. Your selection and keep or trash decisions stay intact.
- In **Compare fine detail**, use **Reset all** to fit both views, even when zoom is unsynced.

## Understand Trash results

**Keep** and **Undo** change review decisions only. To move originals, open the Trash review, check the selection and click **Move selected to Trash**. Wait for the results before closing the dialog.

| Result | What to do |
| --- | --- |
| In Trash | The move was confirmed. Restore from Google Photos Trash or use the macOS recovery tools if needed. |
| Unconfirmed | Check Trash and the original location first. For Google Photos, **Retry** checks the photo again before attempting a move. |
| Skipped | Read the reason beside the photo and resolve it before trying again. |
| Not processed | The operation stopped before reaching this item. Review it before starting another move. |

Moving a Google photo to Trash leaves the local imported copy in `work/`. Local Trash is an opt-in [macOS pilot](WORKFLOWS.md#local-trash-pilot) requiring Swift. Linux and WSL support local review without local Trash.

## Upgrade from an earlier version

1. Stop the server with Ctrl+C and back up `work/`. Extract the new release to a separate folder.
2. To keep existing batches, copy the old `work/` folder into the new installation before starting it. Keep the original photos in place.
3. Start the new server. In `chrome://extensions`, use **Load unpacked** with the new `shutterwinn-extension` folder, or **Reload** if you updated the extension in place. Check that the extension version matches the release and refresh the review page.

If you still see **Full library**, check that you launched the server from the new folder, then hard-refresh the page. Choose photos manually or filter by year or date range.

## Experimental extension-only build

The [standalone extension](STANDALONE.md) runs without a local server. Scans are slower than in the Python edition, and some matches can differ. This separate test build is excluded from the public download.

## Development

Source builds also require Node.js 22.12+ and npm. Run `npm ci --include=dev --include=optional` once, `npm run build` to generate the bundled extension interface after a source checkout, and `npm start` after editing the UI. Run `npm test` for UI tests and `npm run release` to build, scan disposable sample images and package the app. See [release notes](DEPLOY.md) and [review workflows](WORKFLOWS.md).

When you run `bash start.sh` from source, the launcher checks whether the interface files have changed and rebuilds the web and extension interfaces when needed. Reload the unpacked extension in Chrome after a rebuild. The release ZIP includes both interfaces and requires no Node.js installation.

The sample uses a [landscape from Unsplash](https://images.unsplash.com/photo-1470770841072-f978cf4d019e). The sample and interface assets load from your device. Local scans do not require a Google account.

## License

ShutterWinn is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). See [third-party notices](THIRD_PARTY.md) for bundled libraries and the sample photo.

## Source build troubleshooting

If Vite reports “Cannot find native binding”, run `npm ci --include=dev --include=optional` in the project folder, then `npm run build`. This reinstalls the platform-specific Rolldown package for the current Node architecture. Keep the committed lockfile. Avoid copying node_modules between computers or between Intel and Apple Silicon environments. The [prebuilt ZIP](https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip) skips the Node build entirely.
