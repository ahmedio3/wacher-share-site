# ARIA share site

Landing page for links shared from the ARIA Android app, so a shared film or series opens the app instead of a dead page.

- `index.html` — the page itself (Arabic, RTL). It reads the title from the `t` query parameter and opens the app with an Android `intent://` URL built from the current path and query.
- `vercel.json` — catch-all rewrite, so every path serves `index.html`.
- `.well-known/assetlinks.json` — placeholder for Android App Links verification.

Live: https://wacher-app.vercel.app

## Share links

- `/show/movie/{id}` and `/show/tv/{id}` — a film or series by TMDB id, or by
  MovieBox subject id when the id is 19 digits. Title and poster come from
  TMDB / MovieBox through `api/resolve.js`.
- `/show/mal/{malId}` — an anime by its MyAnimeList id, e.g.
  `/show/mal/16498`. Title, year, poster and episode count come from Kitsu's
  public mappings (`/api/resolve?type=mal&id={malId}`, no API key needed),
  and the open button carries `intent://show/mal/{malId}` into the app.

`api/show.js` serves every `/show/...` path with Open Graph metadata for the
work itself, so a shared link previews with its poster instead of the brand
card.

## App identity

Everything that identifies the app sits in one block at the top of the script in `index.html`:

- package: `com.aria.stream`
- scheme: `aria`

The intent looks like `intent://<path?query>#Intent;scheme=aria;package=com.aria.stream;end`.
If the app does not open within ~1.8s of the tap, the button switches to an install link pointing at the app's GitHub releases.
