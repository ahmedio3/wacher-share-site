// Resolves a share id to a display name + poster.
// TMDB ids are short numbers; MovieBox ids are 19-digit subject ids;
// MAL ids are MyAnimeList anime ids, resolved through Kitsu's public
// mappings (the app's fallback), which needs no key.
// Runs server-side so the TMDB key never reaches the browser and because
// the MovieBox API sends no CORS headers.

const TMDB = 'https://api.themoviedb.org/3';
const TMDB_IMG = 'https://image.tmdb.org/t/p/w500';
const MOVIEBOX = 'https://moviebox-fastapi.vercel.app';
const KITSU = 'https://kitsu.io/api/edge';

function json(res, status, body, seconds) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=' + (seconds || 60) + ', stale-while-revalidate=86400');
  res.end(JSON.stringify(body));
}

async function get(url, headers) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 4500);
  try {
    const r = await fetch(url, {
      signal: ctrl.signal,
      headers: Object.assign({ accept: 'application/json' }, headers || {})
    });
    if (!r.ok) return null;
    return await r.json();
  } catch (e) {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fromTmdb(type, id) {
  const key = process.env.TMDB_API_KEY;
  if (!key) return null;
  const query = '?api_key=' + encodeURIComponent(key) + '&language=en-US';
  // A share link can carry the wrong kind (a series linked as /movie/), so try the other one too.
  const data = (await get(TMDB + '/' + type + '/' + id + query)) ||
               (await get(TMDB + '/' + (type === 'movie' ? 'tv' : 'movie') + '/' + id + query));
  if (!data) return null;
  const title = data.title || data.name || '';
  const date = data.release_date || data.first_air_date || '';
  const year = date ? String(date).slice(0, 4) : '';
  const poster = data.poster_path ? TMDB_IMG + data.poster_path : '';
  const out = { source: 'tmdb', title, year, poster };
  // Series carry season/episode counts on the tv endpoint.
  if (typeof data.number_of_seasons === 'number' && data.number_of_seasons > 0) {
    out.seasons = data.number_of_seasons;
    if (typeof data.number_of_episodes === 'number' && data.number_of_episodes > 0) {
      out.episodes = data.number_of_episodes;
    }
  }
  return out;
}

async function fromMovieBox(id) {
  const data = await get(MOVIEBOX + '/item_details?subject_id=' + encodeURIComponent(id));
  const item = data && (data.item || data);
  if (!item || !item.title) return null;
  const out = {
    source: 'moviebox',
    title: item.title || '',
    year: item.year ? String(item.year) : '',
    poster: item.poster || ''
  };
  if (item.type === 'series' && item.seasons_count > 0) out.seasons = item.seasons_count;
  return out;
}

async function fromMal(id) {
  // Kitsu's mappings carry each title's real MAL id; include=item brings
  // the anime itself, so one keyless request resolves the share link.
  const url = KITSU + '/mappings?filter[externalSite]=myanimelist/anime' +
    '&filter[externalId]=' + encodeURIComponent(id) + '&include=item' +
    '&fields[anime]=canonicalTitle,titles,posterImage,startDate,episodeCount,subtype';
  const data = await get(url, {
    accept: 'application/vnd.api+json',
    // Kitsu refuses some default client user-agents; name ourselves.
    'user-agent': 'ARIA-Share/1.0 (+https://wacher-app.vercel.app)'
  });
  const included = data && Array.isArray(data.included) ? data.included : [];
  const item = included.find((entry) => entry && entry.type === 'anime');
  const attrs = item && item.attributes;
  if (!attrs) return null;
  const titles = attrs.titles || {};
  const title = String(titles.en || attrs.canonicalTitle || titles.en_jp || '').trim();
  if (!title) return null;
  const start = String(attrs.startDate || '');
  const posterImage = attrs.posterImage || {};
  const subtype = String(attrs.subtype || '').toLowerCase();
  const out = {
    source: 'mal',
    // Lets the share page pick video.movie vs video.tv_show for the preview.
    kind: subtype === 'movie' ? 'movie' : 'tv',
    title,
    year: /^\d{4}/.test(start) ? start.slice(0, 4) : '',
    poster: posterImage.large || posterImage.medium || posterImage.original || ''
  };
  // A film's single "episode" is not an episode count worth showing.
  if (subtype !== 'movie' &&
      typeof attrs.episodeCount === 'number' && attrs.episodeCount > 0) {
    out.episodes = attrs.episodeCount;
  }
  return out;
}

module.exports = async function handler(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const rawType = (url.searchParams.get('type') || '').toLowerCase();
  const type = rawType === 'tv' || rawType === 'mal' ? rawType : 'movie';
  const id = (url.searchParams.get('id') || '').trim();

  if (!/^\d{1,20}$/.test(id)) return json(res, 200, { ok: false }, 60);

  // MAL ids are their own namespace: resolve them before the MovieBox
  // length check below can claim a long one, and never as a TMDB movie.
  if (type === 'mal') {
    const mal = await fromMal(id);
    if (!mal) return json(res, 200, { ok: false, source: 'mal' }, 300);
    return json(res, 200, Object.assign({ ok: true }, mal), 86400);
  }

  const isMovieBox = id.length >= 15;
  const result = isMovieBox ? await fromMovieBox(id) : await fromTmdb(type, id);

  if (!result || !result.title) {
    // A failed lookup is not an error for the page: it shows the card without a title.
    return json(res, 200, { ok: false, source: isMovieBox ? 'moviebox' : 'tmdb' }, 300);
  }
  return json(res, 200, Object.assign({ ok: true }, result), 86400);
};
