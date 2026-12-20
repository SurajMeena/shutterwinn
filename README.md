# ShutterWinn

Compare photos side by side, choose keepers, and review proposed discards on your own computer. **Duplicate Finder** uses the same review queue and starts with near-identical matching. Only groups marked **Exact byte matches** have matching file hashes.

## Quick start

1. [Download ShutterWinn](https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip) and extract the ZIP. Use macOS or Linux with [Python 3.12+](https://www.python.org/downloads/) and venv support.
2. On macOS, double-click **ShutterWinn.command**. On Linux, or if Finder blocks the launcher, open a terminal in the extracted folder and run `bash start.sh`.
3. The first run downloads the required packages into a private environment and opens [ShutterWinn](http://127.0.0.1:8765/review/). Choose a folder of sample photos to start. Local review needs no Chrome extension or Google account.

Keep the terminal open. Press Ctrl+C to stop, then use the same launcher next time. Set `SHUTTERWINN_OPEN=0` to skip opening the browser. Saved reviews and imports live in `work/`. Back up that folder before updating.

## Open the app from Chrome

The extension includes the full review interface. Run `bash start.sh` and leave the local service running for scans, previews, saved decisions and Trash. After a source checkout, run `npm run build` to generate the extension interface if you have not already built the app.

In `chrome://extensions`, enable Developer mode and load `extension_test` unpacked, or extract the downloadable extension ZIP and load its inner directory. Click **ShutterWinn → Open app**. The extension uses the same batches as the local website. Reload the extension and restart the service after upgrading.

**Keep** proposes all other photos in the current group for discard, preserving existing keepers. Use **Undo** to reverse the group decision. Moving files to Trash requires separate review and confirmation.

## Experimental extension-only build

The [standalone extension](STANDALONE.md) runs without a local server. Scans are slower than in the Python edition, and some matches can differ. This separate test build is excluded from the public download.

## Google Photos (optional, experimental)

No Google Cloud project, OAuth setup, or `credentials.json` is required. Google Photos works through your signed-in Chrome session and the bundled extension. The integration remains experimental because it relies on undocumented Google Photos web behavior.

1. In Chrome, open `chrome://extensions`, enable Developer mode and load the `extension_test` directory unpacked. Remove any old Google Photos Deleter installation first.
2. Open the **ShutterWinn** extension popup and choose **Enable Google Photos access** if prompted. Make sure you are signed in to `photos.google.com` in the same Chrome profile.
3. Choose **Google Photos** in either workspace and pick a **Scan scope**:
   - **Select photos** *(default)* — opens your signed-in Google Photos tab with a floating ShutterWinn bar. Check photos in your timeline, an album, or search, then click **Import**.
   - **Full library** — scans up to 500 of your most recent photos.
   - **By year** — scans up to 500 photos from a chosen year.
   - **Date range** — scans up to 500 photos within a chosen date range.
4. Review the imported full-size photos. Confirm the account and every proposed discard before using Trash. Back up important originals first.

The extension reads your signed-in Google Photos web session for selection, scoped listing, full-size imports, and Trash. These operations depend on undocumented Google behavior and can stop working. The extension accepts connections only from the local review origins. Never share your working directory or an archive of your whole checkout.

## Development

Source builds also require Node.js 22.12+ and npm. Run `npm ci` once and `npm start` after editing the UI. Run `npm test` for UI tests and `npm run release` to build, scan disposable sample images and package the app. See [release notes](DEPLOY.md) and [review workflows](WORKFLOWS.md).

The sample uses a [landscape from Unsplash](https://images.unsplash.com/photo-1470770841072-f978cf4d019e). The interface requests DM Sans from Google Fonts. Local scans do not require a Google account.

## License

ShutterWinn is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). See [third-party notices](THIRD_PARTY.md) for bundled libraries and the sample photo.
