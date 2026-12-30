# Irit

[![Test and deploy](https://github.com/tajreee/irit/actions/workflows/ci.yml/badge.svg)](https://github.com/tajreee/irit/actions/workflows/ci.yml)

Makes PDFs and images smaller, converts between PDF, HEIC, JPG, PNG and WebP, splits PDFs, adds or removes their pages, and bundles files into a ZIP. Everything runs inside your browser: the server only hands out the page, so your files are never uploaded or stored.

*Irit* is Indonesian for thrifty.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npm install
npm run build
npm run preview
```

Then open http://localhost:4173. While changing the code, use `npm run dev` instead.

## Put it on your server

You need Docker, and a domain that points to the server.

1. Copy this folder to the server, without `node_modules` and `dist`.
2. In the folder, create a file named `.env` with your own domain:

   ```
   SITE_ADDRESS=irit.example.com
   ```

3. Start it:

   ```sh
   docker compose up -d --build
   ```

HTTPS certificates are set up and renewed automatically. Ports 80 and 443 must be open.

**To update:** copy the new files over and run the same command again.

**If another web server already uses ports 80 and 443,** leave `SITE_ADDRESS` out, put this in `.env`, and point that server at `http://127.0.0.1:8080`:

```
HTTP_PORT=127.0.0.1:8080
HTTPS_PORT=127.0.0.1:8443
```

Visitors still need HTTPS from that other server.

## Automatic deployment

Every push to `main` runs the tests, builds the Docker image and publishes it to `ghcr.io/tajreee/irit`. Then it updates the server. If a test fails, nothing is published.

To connect a server that has Docker with the Compose plugin:

1. On the server, create the folder `~/irit` with the `.env` file described above.
2. On your computer, make a key used only for this, and allow it on the server:

   ```sh
   ssh-keygen -t ed25519 -f irit_deploy -N "" -C irit-deploy
   ssh-copy-id -i irit_deploy.pub user@your-server
   ```

   The user must be allowed to run `docker`, which is as powerful as root. Keep the private key out of this folder.

3. In the GitHub repository, open Settings > Secrets and variables > Actions and add:

   | Secret | Value |
   |---|---|
   | `DEPLOY_KEY` | everything in the file `irit_deploy` |
   | `DEPLOY_USER` | the server user |
   | `DEPLOY_KNOWN_HOSTS` | the output of `ssh-keyscan your-server`, or `ssh-keyscan -p PORT your-server` |
   | `DEPLOY_PORT` | only if SSH does not use port 22 |
   | `DEPLOY_HOST` | the server's address |

4. In the Actions tab, open "Test and deploy" and choose "Run workflow".

## Good to know

- Results exist only in the open tab. Closing or reloading it removes them, so download first.
- Text-only PDFs barely shrink. Scanned ones shrink the most.
- Black-and-white scans and print (CMYK) images inside PDFs are left as they are.
- Compressing or editing a signed PDF makes its digital signature invalid. Irit tells you when that happens.
- Splitting a PDF keeps bookmarks and links whose page is in the same part. The others are left out.
- Pages added from another PDF keep comments and filled-in forms visible, but no longer editable. That PDF's bookmarks and links are not copied.
- PDFs with a password can't be opened. Save a copy without it first.
- Photo details such as location are removed from images.
- One ZIP can hold up to 2 GB.

## Checks

```sh
npm run typecheck
npm test
npm run build && npm run test:e2e
```

The browser tests use Microsoft Edge. For Chrome, set `BROWSER=chrome`.

## License

AGPL-3.0-or-later, because the PDF engine (MuPDF) uses it. If you run a changed version for other people, they must be able to get its source. Every build includes it: see "Source code" at the bottom of the page.
