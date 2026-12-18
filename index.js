// Gopeed extension: Pornhub downloader.
// Fires on every pornhub.com URL, extracts the source list, resolves the requested quality.

var ORIGIN = "https://www.pornhub.com";
var DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function cfg() {
  var s = gopeed.settings || {};
  return {
    quality: String(s.quality == null || s.quality === "" ? "best" : s.quality).trim(),
    cookie: String(s.cookie == null ? "" : s.cookie).trim(),
    ua: String(s.ua == null ? "" : s.ua).trim() || DEFAULT_UA,
    debug: s.debug === true
  };
}

function log(c, msg) {
  if (c.debug) gopeed.logger.info("[pornhub] " + msg);
}

// fetch with an XHR fallback, so a runtime without fetch still works.
function request(url, headers) {
  if (typeof fetch === "function") return fetch(url, { headers: headers });
  return new Promise(function (resolve, reject) {
    var xhr = new XMLHttpRequest();
    xhr.open("GET", url);
    for (var k in headers) { try { xhr.setRequestHeader(k, headers[k]); } catch (e) {} }
    xhr.onload = function () {
      resolve({
        ok: xhr.status >= 200 && xhr.status < 300,
        status: xhr.status,
        text: function () { return Promise.resolve(xhr.responseText); },
        json: function () { return Promise.resolve(JSON.parse(xhr.responseText)); }
      });
    };
    xhr.onerror = function () { reject(new Error("network error")); };
    xhr.send();
  });
}

function browserHeaders(c, referer, asJson) {
  var h = {
    "User-Agent": c.ua,
    "Accept": asJson
      ? "application/json, text/javascript, */*; q=0.01"
      : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": referer || ORIGIN + "/"
  };
  if (asJson) h["X-Requested-With"] = "XMLHttpRequest";
  if (c.cookie) h.Cookie = c.cookie;
  return h;
}

// Raw-string parsing, no URL constructor dependency.
function viewKey(url) {
  var m = url.match(/[?&]viewkey=([A-Za-z0-9_-]+)/i);
  if (m) return m[1];
  m = url.match(/\/embed\/([A-Za-z0-9_-]+)/i);
  if (m) return m[1];
  return null;
}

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
  var re = /flashvars_\d+\s*=\s*/g, m;
  while ((m = re.exec(html))) {
    var start = m.index + m[0].length;
    if (html.charAt(start) !== "{") continue;
    var raw = sliceObject(html, start);
    if (!raw) continue;
    try { return JSON.parse(raw); } catch (e) { /* next */ }
  }
  return null;
}

function absUrl(u) {
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf("//") === 0) return "https:" + u;
  return ORIGIN + (u.charAt(0) === "/" ? "" : "/") + u;
}

function add(list, seen, url, quality, hls) {
  url = absUrl(String(url)).replace(/\\\//g, "/");
  var key = (hls ? "h:" : "m:") + quality + ":" + url;
  if (seen[key]) return;
  seen[key] = true;
  list.push({ url: url, quality: quality, hls: hls });
}

function fromDefinitions(arr, list, seen) {
  if (!Array.isArray(arr)) return;
  for (var i = 0; i < arr.length; i++) {
    var d = arr[i] || {};
    var url = d.videoUrl || d.video_url || d.url;
    if (!url) continue;
    var hls = d.format === "hls" || /\.m3u8(\?|$)/i.test(url);
    var mp4 = d.format === "mp4" || /\.mp4(\?|$)/i.test(url);
    if (!hls && !mp4) continue;
    var q = parseInt(d.quality, 10);
    add(list, seen, url, isNaN(q) ? 0 : q, hls);
  }
}

// Last resort: scrape escaped media URLs straight out of the HTML.
function fromHtml(html, list, seen) {
  var re = /https?:(?:\\\/|\/){2}[^"'\s\\]+?\.(mp4|m3u8)[^"'\s\\]*/gi, m;
  while ((m = re.exec(html))) {
    var hls = m[1].toLowerCase() === "m3u8";
    var q = 0;
    var qm = m[0].match(/_(\d{3,4})p?\.(?:mp4|m3u8)/i);
    if (qm) q = parseInt(qm[1], 10);
    add(list, seen, m[0], q, hls);
  }
}

function sortList(list) {
  list.sort(function (a, b) {
    if (a.hls !== b.hls) return a.hls ? 1 : -1;
    return b.quality - a.quality;
  });
  return list;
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

function sanitize(s) {
  return String(s)
    .replace(/&#0*39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/[\\/:*?"<>|\r\n\t]/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[.\s]+|[.\s]+$/g, "")
    .substring(0, 120) || "pornhub_video";
}

function fileNameFromUrl(url) {
  var m = url.split("?")[0].split("#")[0].match(/\/([^/]*)$/);
  return sanitize(m && m[1] ? decodeURIComponent(m[1]) : "download");
}

function setHeader(req, name, value) {
  if (typeof req.putHeader === "function") { req.putHeader(name, value); return; }
  var extra = req.extra || {}, headers = {}, k, old = extra.header || {};
  for (k in old) headers[k] = String(old[k]);
  headers[name] = value;
  extra.header = headers;
  req.extra = extra;
}

gopeed.events.onResolve(async function (ctx) {
  var url = ctx.req.url;
  var c = cfg();
  var vk = viewKey(url);

  // Not a video page: behave like a normal download instead of erroring out.
  if (!vk) {
    var n = fileNameFromUrl(url);
    log(c, "no viewkey, passing through " + url);
    ctx.res = { name: n, files: [{ name: n, req: { url: url } }] };
    return;
  }

  var pageUrl = ORIGIN + "/view_video.php?viewkey=" + encodeURIComponent(vk);
  var list = [], seen = {}, fv = null, notes = [];

  // 1) main page
  try {
    var r = await request(pageUrl, browserHeaders(c, ORIGIN + "/", false));
    notes.push("page:" + r.status);
    if (r.ok) {
      var html = await r.text();
      fv = flashvars(html);
      if (fv && fv.mediaDefinitions) {
        var md = fv.mediaDefinitions;
        if (typeof md === "string") { try { md = JSON.parse(md); } catch (e) { md = []; } }
        fromDefinitions(md, list, seen);
      }
      if (!list.length) fromHtml(html, list, seen);
    }
  } catch (e) { notes.push("page:err " + e); }

  // 2) mobile page
  if (!list.length) {
    try {
      var rm = await request("https://m.pornhub.com/view_video.php?viewkey=" + encodeURIComponent(vk), browserHeaders(c, ORIGIN + "/", false));
      notes.push("m:" + rm.status);
      if (rm.ok) {
        var mhtml = await rm.text();
        var mfv = flashvars(mhtml);
        if (mfv && mfv.mediaDefinitions) {
          var mmd = mfv.mediaDefinitions;
          if (typeof mmd === "string") { try { mmd = JSON.parse(mmd); } catch (e) { mmd = []; } }
          fromDefinitions(mmd, list, seen);
        }
        if (!fv && mfv) fv = mfv;
        if (!list.length) fromHtml(mhtml, list, seen);
      }
    } catch (e) { notes.push("m:err " + e); }
  }

  // 3) get_media API
  if (!list.length) {
    try {
      var ra = await request(ORIGIN + "/video/get_media/" + encodeURIComponent(vk), browserHeaders(c, pageUrl, true));
      notes.push("api:" + ra.status);
      if (ra.ok) {
        var data = await ra.json();
        fromDefinitions(Array.isArray(data) ? data : (data && data.mediaDefinitions) || [], list, seen);
      }
    } catch (e) { notes.push("api:err " + e); }
  }

  log(c, vk + " -> " + notes.join(", ") + " | " + list.length + " sources");

  if (!list.length) {
    throw new Error("No source found for " + vk + " (" + notes.join(", ") + "). If the video is premium, age-gated or geo-blocked, paste a Cookie in the extension settings and retry.");
  }

  sortList(list);
  var chosen = pick(list, c.quality);
  var title = sanitize((fv && fv.video_title) || ("pornhub_" + vk));
  var tag = chosen.hls ? "hls" : (chosen.quality ? chosen.quality + "p" : "src");

  log(c, "picked " + tag + " of " + list.map(function (f) { return f.quality || "hls"; }).join("/"));

  ctx.res = {
    name: title,
    files: [
      {
        name: title + "_" + tag + (chosen.hls ? ".m3u8" : ".mp4"),
        req: {
          url: chosen.url,
          extra: {
            header: {
              "User-Agent": c.ua,
              "Accept": "*/*",
              "Referer": pageUrl,
              "Origin": ORIGIN,
              "Cookie": c.cookie
            }
          }
        }
      }
    ]
  };
});

// The CDN 403s without a Referer, so re-apply headers on every task start (incl. HLS segments).
gopeed.events.onStart(function (ctx) {
  var req = ctx.task && ctx.task.meta && ctx.task.meta.req;
  if (!req || !req.url || !/phncdn\.com|pornhub\.com/i.test(req.url)) return;
  var c = cfg();
  setHeader(req, "Referer", ORIGIN + "/");
  setHeader(req, "Origin", ORIGIN);
  setHeader(req, "User-Agent", c.ua);
  if (c.cookie) setHeader(req, "Cookie", c.cookie);
});