# Release process

ShutterWinn is a single-user local app. Publish the source and release archive on GitHub. The Python service and local filesystem access require a local installation. Keep the server on loopback.

1. Follow the README setup, including the optional Picker environment for the missing-credential test. Run `npm ci` and `npm run release`.
2. Attach only `dist/shutterwinn.zip` and `dist/shutterwinn.zip.sha256` as public release assets after verification. Never upload the entire dist directory. The slower, experimental extension-only build stays separate. The public package includes the Python server, built UI and bundled Chrome extension. It excludes development tools, the legacy standalone helper, OAuth files, photos from user libraries, and virtual environments.
3. Verify the archive on a clean machine. Test Google sign-in, import, account mismatch handling and Trash with a disposable account and backed-up sample images before advertising those features as stable.
4. Publish only a clean source snapshot and the matching archive and checksum. Exclude prior history, local configuration and credentials.
