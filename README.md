# wacher share site

Landing page for links shared from the Wacher Android app, so a shared film or series opens the app instead of a dead page.

- `index.html` — the page itself (Arabic, RTL). It reads the title from the `t` query parameter and opens the app with an Android `intent://` URL built from the current path and query.
- `vercel.json` — catch-all rewrite, so every path serves `index.html`.
- `.well-known/assetlinks.json` — placeholder for Android App Links verification.

Live: https://wacher-app.vercel.app

## App identity

Everything that identifies the app sits in one block at the top of the script in `index.html`:

- package: `com.aistudio.cinemios.fxtyr`
- scheme: `wacher`

The intent looks like `intent://<path?query>#Intent;scheme=wacher;package=com.aistudio.cinemios.fxtyr;end`.
If the app does not open within ~1.8s of the tap, the button switches to an install link pointing at the app's GitHub releases.

## Deploys

Every push to `main` deploys automatically to Vercel.

Set `TMDB_API_KEY` in the Vercel project for production; the resolve function reads it from the environment.
