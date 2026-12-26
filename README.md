# ShutterWinn

Compare photos side by side, choose keepers, and review proposed discards on your own computer. **Duplicate Finder** uses the same review queue and starts with near-identical matching. Only groups marked **Exact byte matches** have matching file hashes.

## Quick start

1. [Download ShutterWinn](https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip) and extract the ZIP. Use macOS or Linux with [Python 3.12+](https://www.python.org/downloads/) and venv support.
2. On macOS, double-click **ShutterWinn.command**. On Linux, or if Finder blocks the launcher, open a terminal in the extracted folder and run `bash start.sh`.
3. The first run downloads the required packages into a private environment and opens [ShutterWinn](http://127.0.0.1:8765/review/). Choose a folder of sample photos to start. Local review needs no Chrome extension or Google account.

Keep the terminal open. Press Ctrl+C to stop, then use the same launcher next time. Set `SHUTTERWINN_OPEN=0` to skip opening the browser. Saved reviews and imports live in `work/`. Back up that folder before updating.

**Keep** proposes all other photos in the current group for discard, preserving existing keepers. Use **Undo** to reverse the group decision. Moving files to Trash requires separate review and confirmation.

## Local folders and batch limits

A scan supports up to 500 review items. A matched RAW and JPEG pair counts as one local item. Google Photos and the experimental browser edition accept up to 500 photos per batch.

On Ubuntu under WSL, **Choose folder** opens a Windows folder dialog using Windows PowerShell. If Windows interoperability is disabled, paste the Linux path directly, for example `/mnt/c/Users/you/Pictures`. You can also paste a Windows drive path such as `C:\Users\you\Pictures` when `wslpath` is available. On desktop Linux the picker uses Zenity or KDialog when available. Local Trash remains macOS-only.

## Google Photos (optional, experimental)

No Google Cloud project, OAuth setup, or `credentials.json` is required. Google Photos works through your signed-in Chrome session and the bundled extension. The integration remains experimental because it relies on undocumented Google Photos web behavior.

1. In Chrome, open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked** to select the `extension_test` folder. Remove any old Google Photos Deleter installation first.
2. Sign in to Google Photos in the same Chrome profile. Choose **Google Photos** in ShutterWinn and click **Enable Google Photos access** if prompted. Allow library and full-size download access before choosing photos.
3. Click **Select photos in Google Photos**. Check photos in your timeline, an album, or search, then click **Import** on the floating ShutterWinn bar. Chrome returns to the original tab. You can also scan by date instead of selecting individual photos.
   - **By year** — scans up to 500 photos from a chosen year.
   - **Date range** — scans up to 500 photos within a chosen date range.
4. Review the imported full-size photos. Confirm the account and every proposed discard before using Trash. Back up important originals first.

Once installed, you can also reopen the app anytime from Chrome via **ShutterWinn → Open app** (it uses the same local server and batches). Reload the extension and restart ShutterWinn after upgrading.

The extension reads your signed-in Google Photos web session for selection, scoped listing, full-size imports, and Trash. These operations depend on undocumented Google behavior and can stop working. The extension accepts connections only from the local review origins. Never share your working directory or an archive of your whole checkout.

## Experimental extension-only build

The [standalone extension](STANDALONE.md) runs without a local server. Scans are slower than in the Python edition, and some matches can differ. This separate test build is excluded from the public download.

## Development

Source builds also require Node.js 22.12+ and npm. Run `npm ci --include=dev --include=optional` once, `npm run build` to generate the bundled extension interface after a source checkout, and `npm start` after editing the UI. Run `npm test` for UI tests and `npm run release` to build, scan disposable sample images and package the app. See [release notes](DEPLOY.md) and [review workflows](WORKFLOWS.md).

The sample uses a [landscape from Unsplash](https://images.unsplash.com/photo-1470770841072-f978cf4d019e). The interface requests DM Sans from Google Fonts. Local scans do not require a Google account.

## License

ShutterWinn is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). See [third-party notices](THIRD_PARTY.md) for bundled libraries and the sample photo.

## Source build troubleshooting

If Vite reports “Cannot find native binding”, run `npm ci --include=dev --include=optional` in the project folder, then `npm run build`. This reinstalls the platform-specific Rolldown package for the current Node architecture. Keep the committed lockfile. Avoid copying node_modules between computers or between Intel and Apple Silicon environments. The [prebuilt ZIP](https://github.com/SurajMeena/shutterwinn/releases/latest/download/shutterwinn.zip) skips the Node build entirely.
