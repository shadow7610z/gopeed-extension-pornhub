// Gopeed extension: Pornhub downloader.

var ORIGIN = "https://www.pornhub.com";
var DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function cfg() {
  var s = gopeed.settings || {};
  var q = parseInt(s.quality, 10);
  return {
    quality: isNaN(q) ? 0 : q,
    cookie: String(s.cookie == null ? "" : s.cookie).trim(),
    ua: String(s.ua == null ? "" : s.ua).trim() || DEFAULT_UA
  };
}

function log(msg) {
  gopeed.logger.info("[pornhub] " + msg);
}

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

function headers(c, referer, asJson) {
  var h = {
    "User-Agent": c.ua,
    "Accept": asJson
      ? "application/json, text/javascript, */*; q=0.01"
      : "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
    "Referer": referer
  };
  if (asJson) h["X-Requested-With"] = "XMLHttpRequest";
  if (c.cookie) h.Cookie = c.cookie;
  return h;
}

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
    else if (ch === "}") { depth--; if (depth === 0) return src.substring(start, i + 1); }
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
    try { return JSON.parse(raw); } catch (e) {}
  }
  return null;
}

function absUrl(u) {
  u = String(u).replace(/\\\//g, "/");
  if (/^https?:\/\//i.test(u)) return u;
  if (u.indexOf("//") === 0) return "https:" + u;
  return ORIGIN + (u.charAt(0) === "/" ? "" : "/") + u;
}

function push(list, seen, url, quality, hls) {
  url = absUrl(url);
  var key = url.split("?")[0];
  if (seen[key]) return;
  seen[key] = true;
  list.push({ url: url, quality: quality, hls: hls });
}

function fromDefs(arr, list, seen) {
  if (!Array.isArray(arr)) return 0;
  var n = 0;
  for (var i = 0; i < arr.length; i++) {
    var d = arr[i] || {};
    var url = d.videoUrl || d.video_url || d.url;
    if (!url) continue;
    var hls = d.format === "hls" || /\.m3u8(\?|$)/i.test(url);
    var mp4 = d.format === "mp4" || /\.mp4(\?|$)/i.test(url);
    if (!hls && !mp4) continue;
    var q = parseInt(d.quality, 10);
    push(list, seen, url, isNaN(q) ? 0 : q, hls);
    n++;
  }
  return n;
}

function fromHtml(html, list, seen) {
  var re = /https?:(?:\\\/|\/){2}[^"'\s\\]+?\.(mp4|m3u8)[^"'\s\\]*/gi, m, n = 0;
  while ((m = re.exec(html))) {
    var q = 0;
    var qm = m[0].match(/_(\d{3,4})p?\.(?:mp4|m3u8)/i);
    if (qm) q = parseInt(qm[1], 10);
    push(list, seen, m[0], q, m[1].toLowerCase() === "m3u8");
    n++;
  }
  return n;
}

// One source of truth for trying a page: returns parsed flashvars or null.
async function tryPage(url, c, notes, label) {
  try {
    var r = await request(url, headers(c, ORIGIN + "/", false));
    notes.push(label + ":" + r.status);
    if (!r.ok) return null;
    var html = await r.text();
    if (html.length < 2000) { notes.push(label + ":short"); return null; }
    return { html: html, fv: flashvars(html) };
  } catch (e) {
    notes.push(label + ":err");
    return null;
  }
}

function pick(list, want) {
  var mp4 = list.filter(function (f) { return !f.hls; });
  var pool = mp4.length ? mp4 : list;
  if (!want) return pool[0];
  for (var i = 0; i < pool.length; i++) if (pool[i].quality === want) return pool[i];
  var above = pool.filter(function (f) { return f.quality > want; })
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
    .substring(0, 110) || "pornhub_video";
}

function setHeader(req, name, value) {
  if (typeof req.putHeader === "function") { req.putHeader(name, value); return; }
  var extra = req.extra || {}, h = {}, k, old = extra.header || {};
  for (k in old) h[k] = String(old[k]);
  h[name] = value;
  extra.header = h;
  req.extra = extra;
}

gopeed.events.onResolve(async function (ctx) {
  var url = ctx.req.url;
  log("onResolve " + url);

  var c = cfg();
  var vk = viewKey(url);
  if (!vk) {
    log("no viewkey, passthrough");
    ctx.res = { name: url.split("?")[0].split("/").pop() || "download", files: [{ name: url.split("?")[0].split("/").pop() || "download", req: { url: url } }] };
    return;
  }

  var notes = [], list = [], seen = {}, fv = null, referer = ORIGIN + "/";

  // 1) desktop page
  var p1 = await tryPage(ORIGIN + "/view_video.php?viewkey=" + encodeURIComponent(vk), c, notes, "page");
  if (p1) {
    fv = p1.fv;
    if (fv && fv.mediaDefinitions) {
      var md = fv.mediaDefinitions;
      if (typeof md === "string") { try { md = JSON.parse(md); } catch (e) { md = []; } }
      if (!fromDefs(md, list, seen)) notes.push("page:emptydefs");
    }
    if (!list.length) fromHtml(p1.html, list, seen);
  }

  // 2) embed page
  if (!list.length) {
    var embedUrl = ORIGIN + "/embed/" + encodeURIComponent(vk);
    var p2 = await tryPage(embedUrl, c, notes, "embed");
    if (p2) {
      if (!fv && p2.fv) fv = p2.fv;
      if (p2.fv && p2.fv.mediaDefinitions) {
        var md2 = p2.fv.mediaDefinitions;
        if (typeof md2 === "string") { try { md2 = JSON.parse(md2); } catch (e) { md2 = []; } }
        fromDefs(md2, list, seen);
      }
      if (!list.length) fromHtml(p2.html, list, seen);
      if (list.length) referer = embedUrl;
    }
  }

  // 3) get_media API
  if (!list.length) {
    try {
      var ra = await request(ORIGIN + "/video/get_media/" + encodeURIComponent(vk), headers(c, ORIGIN + "/view_video.php?viewkey=" + encodeURIComponent(vk), true));
      notes.push("api:" + ra.status);
      if (ra.ok) {
        var txt = await ra.text();
        var data;
        try { data = JSON.parse(txt); } catch (e) { data = null; notes.push("api:notjson"); }
        if (data) fromDefs(Array.isArray(data) ? data : data.mediaDefinitions, list, seen);
      }
    } catch (e) { notes.push("api:err"); }
  }

  log(vk + " attempts=" + notes.join(",") + " found=" + list.length);

  if (!list.length) {
    throw new Error("Pornhub resolve failed [" + notes.join(", ") + "] cookie=" + (c.cookie ? "set" : "empty") +
      ". 403/empty defs usually means a Cookie is needed; if every attempt errored, the extension may not be reaching pornhub.com.");
  }

  list.sort(function (a, b) {
    if (a.hls !== b.hls) return a.hls ? 1 : -1;
    return b.quality - a.quality;
  });

  var chosen = pick(list, c.quality);
  var title = sanitize((fv && fv.video_title) || ("pornhub_" + vk));
  var tag = chosen.hls ? "hls" : (chosen.quality ? chosen.quality + "p" : "src");
  log("chosen " + tag + " from [" + list.map(function (f) { return f.quality || "hls"; }).join(",") + "]");

  ctx.res = {
    name: title,
    files: [{
      name: title + "_" + tag + (chosen.hls ? ".m3u8" : ".mp4"),
      req: {
        url: chosen.url,
        extra: {
          header: {
            "User-Agent": c.ua,
            "Accept": "*/*",
            "Referer": referer,
            "Origin": ORIGIN,
            "Cookie": c.cookie
          }
        }
      }
    }]
  };
});

gopeed.events.onStart(function (ctx) {
  var req = ctx.task && ctx.task.meta && ctx.task.meta.req;
  if (!req || !req.url || !/phncdn\.com|pornhub\.com/i.test(req.url)) return;
  var c = cfg();
  setHeader(req, "Referer", ORIGIN + "/");
  setHeader(req, "Origin", ORIGIN);
  setHeader(req, "User-Agent", c.ua);
  if (c.cookie) setHeader(req, "Cookie", c.cookie);
});