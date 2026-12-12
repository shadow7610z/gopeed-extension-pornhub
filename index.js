'use strict';

const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function hostOf(u) {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch (e) {
    return 'pornhub.com';
  }
}

function headersFor(host) {
  return {
    'User-Agent': gopeed.settings.ua || DEFAULT_UA,
    'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Accept-Language': 'en-US,en;q=0.9',
    'Referer': 'https://www.' + host + '/',
    'Origin': 'https://www.' + host
  };
}

function cookieString() {
  const parts = [
    'age_verified=1',
    'accessAgeDisclaimerPH=1',
    'accessAgeDisclaimerUK=1',
    'accessPH=1',
    'platform=pc'
  ];
  const extra = (gopeed.settings.cookie || '').trim().replace(/^;\s*/, '').replace(/\s*;$/, '');
  if (extra) parts.push(extra);
  return parts.join('; ');
}

function viewkeyOf(raw) {
  const url = new URL(raw);
  const q = url.searchParams.get('viewkey');
  if (q) return q;
  let m = url.pathname.match(/\/(?:embed|view_video|video\/show)\/([0-9a-zA-Z_]+)/);
  if (m) return m[1];
  m = url.pathname.match(/^\/embed\/([0-9a-zA-Z_]+)/);
  return m ? m[1] : null;
}

function safeName(s) {
  return s
    .replace(/[\\/:*?"<>|\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 120) || 'pornhub-video';
}

function qualityOf(entry) {
  const q = parseInt(entry.quality || entry.height || 0, 10);
  return isNaN(q) ? 0 : q;
}

async function getText(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.text();
}

async function getJson(url, headers) {
  const res = await fetch(url, { headers });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + url);
  return res.json();
}

/* Parse a master m3u8 into individual variant playlists. */
function parseMaster(text, masterUrl) {
  const out = [];
  const lines = text.split(/\r?\n/);
  let pending = null;
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    if (t.startsWith('#EXT-X-STREAM-INF')) {
      const r = t.match(/RESOLUTION=\d+x(\d+)/i);
      pending = r ? parseInt(r[1], 10) : 0;
      continue;
    }
    if (t.startsWith('#')) continue;
    const abs = new URL(t, masterUrl).toString();
    out.push({ url: abs, quality: pending || 0 });
    pending = null;
  }
  return out;
}

/* Pull flashvars / qualityItems assignments out of the page. */
function parsePage(html) {
  const result = { title: null, defs: [] };

  let m = html.match(/<meta[^>]+property=["']twitter:title["'][^>]+content=["']([^"']+)["']/i);
  if (!m) m = html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']twitter:title["']/i);
  if (!m) m = html.match(/<h1[^>]*class=["'][^"']*title[^"']*["'][^>]*>([\s\S]*?)<\/h1>/i);
  if (!m) m = html.match(/data-video-title=["']([^"']+)["']/i);
  if (m) result.title = m[1].replace(/<[^>]+>/g, '').trim();

  const fv = html.match(/var\s+flashvars_\d+\s*=\s*(\{[\s\S]+?\});/);
  if (fv) {
    try {
      const data = JSON.parse(fv[1]);
      const defs = data.mediaDefinitions;
      if (Array.isArray(defs)) {
        for (const d of defs) {
          if (!d || typeof d !== 'object') continue;
          const url = d.videoUrl;
          if (typeof url !== 'string' || !url) continue;
          const isHls = /m3u8/i.test(url) || /hls/i.test(d.format || '');
          result.defs.push({ url, quality: qualityOf(d), hls: isHls, endpoint: /\/video\/get_media/.test(url) });
        }
      }
      if (!result.title && data.video_title) result.title = String(data.video_title).trim();
    } catch (e) {
      gopeed.logger.warn('flashvars parse failed: ' + e.message);
    }
  }

  /* Fallback: qualityItems_* / media_* / quality_* JS variables */
  const assignRe = /var\s+(qualityItems_\d+|media_\d+|quality_\d+)\s*=\s*([\s\S]+?);/g;
  let a;
  while ((a = assignRe.exec(html)) !== null) {
    const key = a[1];
    let val = a[2].trim();
    if (key.startsWith('qualityItems_')) {
      try {
        const arr = JSON.parse(val.replace(/\/\*[\s\S]*?\*\//g, ''));
        if (Array.isArray(arr)) {
          for (const it of arr) {
            if (it && typeof it.url === 'string') {
              result.defs.push({ url: it.url, quality: qualityOf(it), hls: /m3u8/i.test(it.url) });
            }
          }
        }
      } catch (e) { /* ignore */ }
      continue;
    }
    val = val.replace(/^["']|["']$/g, '');
    if (/^https?:\/\//.test(val)) {
      result.defs.push({ url: val, quality: 0, hls: /m3u8/i.test(val) });
    }
  }

  return result;
}

gopeed.events.onResolve(async function (ctx) {
  if (typeof __gopeed_setFingerprint === 'function') __gopeed_setFingerprint('chrome');

  const raw = ctx.req.url;
  const host = hostOf(raw);
  const viewkey = viewkeyOf(raw);
  if (!viewkey) throw new Error('No viewkey found in: ' + raw);

  const headers = headersFor(host);
  headers['Cookie'] = cookieString();

  const pageUrl = 'https://www.' + host + '/view_video.php?viewkey=' + encodeURIComponent(viewkey);
  gopeed.logger.info('resolving ' + pageUrl);

  const html = await getText(pageUrl, headers);

  if (/class=["']geoBlocked["']/.test(html) || /This content is unavailable in your country/.test(html)) {
    throw new Error('Geo-restricted video.');
  }
  if (/id=["']lockedPlayer["']/.test(html)) {
    throw new Error('Video is locked (premium). Add your cookie in the extension settings.');
  }

  const parsed = parsePage(html);
  const title = safeName(parsed.title || ('pornhub-' + viewkey));

  /* Expand endpoint-style definitions */
  const defs = [];
  for (const d of parsed.defs) {
    if (d.endpoint) {
      try {
        const list = await getJson(d.url, headers);
        if (Array.isArray(list)) {
          for (const it of list) {
            if (it && typeof it.videoUrl === 'string' && it.videoUrl) {
              defs.push({ url: it.videoUrl, quality: qualityOf(it), hls: /m3u8/i.test(it.videoUrl) });
            }
          }
        }
      } catch (e) {
        gopeed.logger.warn('get_media failed: ' + e.message);
      }
      continue;
    }
    defs.push(d);
  }

  if (!defs.length) {
    const dl = html.match(/class=["']downloadBtn["'][^>]+href=["']([^"']+)["']/i);
    if (dl) defs.push({ url: dl[1], quality: 0, hls: /m3u8/i.test(dl[1]) });
  }
  if (!defs.length) throw new Error('No playable sources found (deleted, private, or markup changed).');

  /* Expand HLS masters, keep single-file mp4 as-is */
  const includeHls = gopeed.settings.includeHls !== false;
  const files = [];
  const seen = new Set();

  for (const d of defs) {
    if (!includeHls && d.hls) continue;
    let variants = [{ url: d.url, quality: d.quality, hls: d.hls }];

    if (d.hls && /master/i.test(d.url) === false && /m3u8/i.test(d.url)) {
      try {
        const text = await getText(d.url, headers);
        if (/#EXT-X-STREAM-INF/i.test(text)) {
          const v = parseMaster(text, d.url);
          if (v.length) variants = v.map((x) => ({ url: x.url, quality: x.quality, hls: true }));
        }
      } catch (e) {
        gopeed.logger.warn('master m3u8 failed: ' + e.message);
      }
    }

    for (const v of variants) {
      if (seen.has(v.url)) continue;
      seen.add(v.url);
      files.push(v);
    }
  }

  if (!files.length) throw new Error('No downloadable variants after filtering.');

  files.sort((a, b) => {
    if (a.hls !== b.hls) return a.hls ? 1 : -1;
    return b.quality - a.quality;
  });

  const mapped = files.map((f, i) => {
    const label = f.quality ? f.quality + 'p' : 'quality-' + (files.length - i);
    const ext = f.hls ? '.mp4' : (f.url.split('?')[0].match(/\.(\w{2,4})$/) || [0, '.mp4'])[1];
    return {
      name: title + ' - ' + label + (f.hls ? ' (HLS)' : '') + '.' + ext,
      req: {
        url: f.url,
        extra: {
          header: {
            'User-Agent': headers['User-Agent'],
            'Referer': headers.Referer,
            'Origin': headers.Origin,
            'Cookie': headers.Cookie
          }
        }
      }
    };
  });

  ctx.res = { name: title, files: mapped };
  gopeed.logger.info('resolved ' + mapped.length + ' variants');
});