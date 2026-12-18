// Gopeed extension: Pornhub downloader
// Extracts the mediaDefinitions list from the video page (or the get_media API as a fallback)
// and resolves the requested quality to a direct file request with the headers the CDN needs.

var ORIGIN = "https://www.pornhub.com";
var DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function cfg() {
  var s = gopeed.settings || {};
  return {
    quality: String(s.quality == null || s.quality === "" ? "best" : s.quality).trim(),
    cookie: String(s.cookie == null ? "" : s.cookie).trim(),
    ua: String(s.ua == null ? "" : s.ua).trim() || DEFAULT_UA
  };
}

function pageHeaders(c, referer) {
  var h = {
    "User-Agent": c.ua,
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": referer || ORIGIN + "/"
  };
  if (c.cookie) h.Cookie = c.cookie;
  return h;
}

function mediaHeaders(c, referer) {
  var h = {
    "User-Agent": c.ua,
    "Accept": "*/*",
    "Referer": referer || ORIGIN + "/",
    "Origin": ORIGIN
  };
  if (c.cookie) h.Cookie = c.cookie;
  return h;
}

function viewKey(url) {
  var u;
  try { u = new URL(url); } catch (e) { return null; }
  if (u.hostname.toLowerCase().indexOf("pornhub.com") < 0) return null;
  var vk = u.searchParams.get("viewkey");
  if (vk && /^[A-Za-z0-9_-]+$/.test(vk.trim())) return vk.trim();
  var m = u.pathname.match(/^\/embed\/([A-Za-z0-9_-]+)/);
  if (m) return m[1];
  return null;
}

// Returns the raw {...} object starting at `start`, respecting strings and escapes.
function sliceObject(src, start) {
  var depth = 0, inStr = false, esc = false, quote = "";
  for (var i = start; i < src.length; i++) {
    var ch = src.charAt(i);
    if (inStr) {
      if (esc) esc = false;
      else if (ch === "\\") esc = true;
      else if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return src.substring(start, i + 1);
    }
  }
  return null;
}

function flashvars(html) {
  var re = /var\s+flashvars_\d+\s*=\s*/g, m;
  while ((m = re.exec(html))) {
    var start = m.index + m[0].length;
    if (html.charAt(start) !== "{") continue;
    var raw = sliceObject(html, start);
    if (!raw) continue;
    try { return JSON.parse(raw); } catch (e) { /* try next */ }
  }
  return null;
}

function absUrl(u) {
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf("//") === 0) return "https:" + u;
  return ORIGIN + (u.charAt(0) === "/" ? "" : "/") + u;
}

function normalize(arr) {
  var out = [], seen = {};
  if (!Array.isArray(arr)) return out;
  for (var i = 0; i < arr.length; i++) {
    var d = arr[i] || {};
    var url = d.videoUrl || d.video_url || d.url;
    if (!url) continue;
    url = absUrl(String(url));
    var hls = d.format === "hls" || /\.m3u8(\?|$)/i.test(url);
    var mp4 = d.format === "mp4" || /\.mp4(\?|$)/i.test(url);
    if (!hls && !mp4) continue;
    var q = parseInt(d.quality, 10);
    if (isNaN(q)) q = 0;
    var key = (hls ? "h:" : "m:") + q;
    if (seen[key]) continue;
    seen[key] = true;
    out.push({ url: url, quality: q, hls: hls });
  }
  // progressive MP4 first, then highest quality
  out.sort(function (a, b) {
    if (a.hls !== b.hls) return a.hls ? 1 : -1;
    return b.quality - a.quality;
  });
  return out;
}

function pick(list, want) {
  var mp4 = list.filter(function (f) { return !f.hls; });
  var pool = mp4.length ? mp4 : list;
  var target = parseInt(want, 10);
  if (want === "best" || isNaN(target)) return pool[0];
  for (var i = 0; i < pool.length; i++) if (pool[i].quality === target) return pool[i];
  var above = pool.filter(function (f) { return f.quality > target; })
                 .sort(function (a, b) { return a.quality - b.quality; });
  return above.length ? above[0] : pool[0];
}

function decode(s) {
  return String(s)
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

function sanitize(s) {
  return decode(s)
    .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .substring(0, 120) || "pornhub_video";
}

function setHeader(req, name, value) {
  if (typeof req.putHeader === "function") { req.putHeader(name, value); return; }
  var extra = req.extra || {};
  var headers = {}, k;
  var old = extra.header || {};
  for (k in old) headers[k] = String(old[k]);
  headers[name] = value;
  extra.header = headers;
  req.extra = extra;
}

gopeed.events.onResolve(async function (ctx) {
  var url = ctx.req.url;
  var vk = viewKey(url);
  if (!vk) throw new Error("Not a Pornhub video link. Use https://www.pornhub.com/view_video.php?viewkey=... or an /embed/ link.");

  var c = cfg();
  var pageUrl = ORIGIN + "/view_video.php?viewkey=" + encodeURIComponent(vk);
  var fv = null, list = [];

  try {
    var resp = await fetch(pageUrl, { headers: pageHeaders(c, ORIGIN + "/") });
    if (resp.ok) fv = flashvars(await resp.text());
  } catch (e) {
    gopeed.logger.warn("page fetch failed: " + e);
  }

  if (fv && fv.mediaDefinitions) {
    var md = fv.mediaDefinitions;
    if (typeof md === "string") {
      try { md = JSON.parse(md); } catch (e) { md = []; }
    }
    list = normalize(md);
  }

  if (!list.length) {
    try {
      var api = await fetch(ORIGIN + "/video/get_media/" + encodeURIComponent(vk), {
        headers: Object.assign(pageHeaders(c, pageUrl), {
          "Accept": "application/json, text/javascript, */*; q=0.01",
          "X-Requested-With": "XMLHttpRequest"
        })
      });
      if (api.ok) {
        var data = await api.json();
        list = normalize(Array.isArray(data) ? data : (data && data.mediaDefinitions) || []);
      }
    } catch (e) {
      gopeed.logger.warn("get_media fallback failed: " + e);
    }
  }

  if (!list.length) {
    throw new Error("No downloadable source found. The video may be premium, geo-blocked or age-gated - add a Cookie in the extension settings and retry.");
  }

  var chosen = pick(list, c.quality);
  var title = sanitize((fv && fv.video_title) || ("pornhub_" + vk));
  var tag = chosen.hls ? "hls" : (chosen.quality ? chosen.quality + "p" : "src");
  var ext = chosen.hls ? ".m3u8" : ".mp4";

  gopeed.logger.info("resolved " + vk + " -> " + tag + " (" + list.length + " sources)");

  ctx.res = {
    name: title,
    files: [
      {
        name: title + "_" + tag + ext,
        req: {
          url: chosen.url,
          extra: { header: mediaHeaders(c, pageUrl) }
        }
      }
    ]
  };
});

// Pornhub's CDN rejects requests without a Referer, so re-apply the headers
// on every task that starts (including HLS segment tasks).
gopeed.events.onStart(function (ctx) {
  var req = ctx.task && ctx.task.meta && ctx.task.meta.req;
  if (!req || !req.url || !/phncdn\.com|pornhub\.com/i.test(req.url)) return;
  var c = cfg();
  setHeader(req, "Referer", ORIGIN + "/");
  setHeader(req, "User-Agent", c.ua);
  setHeader(req, "Origin", ORIGIN);
  if (c.cookie) setHeader(req, "Cookie", c.cookie);
});