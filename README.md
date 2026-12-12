# Gopeed Extension: Pornhub Downloader

A [Gopeed](https://gopeed.com) extension that resolves Pornhub video pages into every available quality, then lets you pick which one to download. Works on Windows, Linux, macOS and Android — extensions run in the same engine on every platform Gopeed supports.

- Direct MP4 sources listed first, highest quality first
- Optional HLS (m3u8) variants, with master playlists expanded into individual resolutions
- Multiple extraction paths (`flashvars` → `mediaDefinitions`, `video/get_media`, `qualityItems`, `downloadBtn` fallback) so a single markup change doesn't kill it
- Age-gate cookies, `Origin` and `Referer` attached automatically — the CDN returns HTTP 412 without them
- Optional cookie field for premium, private or region-locked videos

## Requirements

- Gopeed **v1.5.0 or newer** (extension support landed in v1.4.0; newer builds have the `fetch`/fingerprint APIs this relies on)
- A Pornhub video URL, e.g. `https://www.pornhub.com/view_video.php?viewkey=xxxxxxxx`

## Install

### From a git URL (recommended, gives you updates)

1. Gopeed → **Extensions** → paste `https://github.com/shadow7610z/gopeed-extension-pornhub`
2. Click **Install**

Android: same flow. Extensions installed this way update when the repo is updated.

### From a local folder (desktop only)

1. Clone or download this repo
2. Gopeed → **Extensions** → click **Install** five times in a row to enable developer mode
3. Select the repo folder

Developer mode and local-folder install are desktop-only. On Android, use the git URL method, or install the unpacked folder from a shared storage path if your build supports it.

### From a zip

Zip the *contents* of the folder (not the folder itself) so `manifest.json` sits at the archive root, and name it `venice@pornhub-downloader.zip`.

## Usage

1. Copy a video page URL
2. In Gopeed: **New Task** → paste → resolve
3. The resolved task lists every quality with checkboxes — tick the one you want
4. Start the download

Quality labels are the video's actual resolution (`1080p`, `720p`, `480p`, …). Entries marked `(HLS)` are adaptive streams; Gopeed downloads and merges the segments itself.

## Settings

| Setting | Default | Purpose |
| --- | --- | --- |
| Cookie | empty | Paste a logged-in cookie string for premium/private videos. Age cookies are added automatically either way. |
| User-Agent | Desktop Chrome | Override if Pornhub serves you a degraded page. |
| Include HLS (m3u8) variants | on | Turn off to see only direct MP4 files. |

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| `No playable sources found` | Video deleted, private, or locked. Add a cookie and retry. |
| `Video is locked (premium)` | Premium-only title — a cookie from a premium account is required. |
| `Geo-restricted video` | Blocked in your region; use a proxy/VPN at the Gopeed level. |
| Download starts then 403s | The signed CDN link expired. Re-resolve the page to get fresh URLs. |
| Task resolves but files are empty | Site markup changed. Check `logs/extension.log` — the log line names the stage that failed. |
| Nothing resolves at all | Extension not enabled, or the URL is a playlist/profile page rather than a single video. |

Logs live in the `logs/extension.log` file under the Gopeed install directory. `debug` lines only appear for extensions installed in developer mode.

## Limitations

- **Single videos only.** Playlist, channel, model and search pages aren't expanded yet.
- Signed CDN URLs expire (typically within a day) — download soon after resolving.
- No subtitle or audio-track selection; `closedCaptionsFile` is ignored.
- Pornhub changes its player markup periodically. If extraction breaks, the fallback chain usually survives it, but a fix may be needed for structural changes.

## Disclaimer

For personal use. Downloading doesn't grant redistribution rights — respect the uploader's terms.

## License

MIT
