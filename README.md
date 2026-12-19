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

The maintainer has verified that Google Photos works with a live account using the Python server and bundled Chrome extension. The integration remains experimental because it relies on undocumented Google Photos behavior.

```sh
python3 -m venv code/.venv
code/.venv/bin/python -m pip install -r code/requirements-picker.txt
```

1. Enable Google Photos Picker API in your Google Cloud project. Create a Desktop app OAuth client and save its JSON as `code/credentials.json`. Add your account as a test user if required.
2. In Chrome, open `chrome://extensions`, enable Developer mode and load the `extension_test` directory unpacked. Remove any old Google Photos Deleter installation first.
3. Choose **Google Photos** in either workspace. Sign in when prompted and pick photos from the account open in Chrome.
4. Review the imported photos. Confirm the account and every proposed discard before using Trash. Back up important originals first.

The extension reads the Picker selection and uses the signed-in Google Photos web interface for full-size imports and Trash. These operations depend on undocumented Google behavior and can stop working. The extension accepts connections only from the local review origins. Never share the login token, client JSON, working directory, or an archive of your whole checkout.

## Development

Source builds also require Node.js 22.12+ and npm. Run `npm ci` once and `npm start` after editing the UI. Run `npm test` for UI tests and `npm run release` to build, scan disposable sample images and package the app. See [release notes](DEPLOY.md) and [review workflows](WORKFLOWS.md).

The sample uses a [landscape from Unsplash](https://images.unsplash.com/photo-1470770841072-f978cf4d019e). The interface requests DM Sans from Google Fonts. Local scans do not require a Google account.

## License

ShutterWinn is licensed under the [GNU Affero General Public License v3.0 only](LICENSE). See [third-party notices](THIRD_PARTY.md) for bundled libraries and the sample photo.
