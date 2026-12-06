const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.8,en;q=0.7",
  "Cookie": "CONSENT=YES+cb.20210328-17-p0.en+FX+417"
};

function decodeHtml(str) {
  if (!str) return "";
  return str
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/\\u0026/g, "&")
    .replace(/\u0026/g, "&");
}

function parseDurationTextToMinutes(text) {
  if (!text) return 30;
  const parts = text.trim().split(":").map(Number);
  if (parts.some(isNaN)) return 30;
  let totalSec = 0;
  if (parts.length === 3) {
    totalSec = parts[0] * 3600 + parts[1] * 60 + parts[2];
  } else if (parts.length === 2) {
    totalSec = parts[0] * 60 + parts[1];
  } else {
    totalSec = parts[0];
  }
  return Math.max(1, Math.round(totalSec / 60));
}

function extractBalancedJson(html, marker) {
  const markerIdx = html.indexOf(marker);
  if (markerIdx === -1) return null;
  const startIdx = html.indexOf("{", markerIdx + marker.length);
  if (startIdx === -1) return null;

  let depth = 0;
  let inString = false;
  let escapeNext = false;

  for (let i = startIdx; i < html.length; i++) {
    const ch = html[i];
    if (escapeNext) {
      escapeNext = false;
      continue;
    }
    if (ch === "\\") {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (!inString) {
      if (ch === "{") depth++;
      else if (ch === "}") {
        depth--;
        if (depth === 0) {
          return html.slice(startIdx, i + 1);
        }
      }
    }
  }
  return null;
}

function scanRenderersAndContinuations(obj, videos = [], continuations = []) {
  if (!obj || typeof obj !== "object") return;

  if (obj.playlistVideoRenderer && obj.playlistVideoRenderer.videoId) {
    videos.push(obj.playlistVideoRenderer);
    return;
  }
  if (obj.playlistPanelVideoRenderer && obj.playlistPanelVideoRenderer.videoId) {
    videos.push(obj.playlistPanelVideoRenderer);
    return;
  }
  if (
    obj.continuationItemRenderer &&
    obj.continuationItemRenderer.continuationEndpoint &&
    obj.continuationItemRenderer.continuationEndpoint.continuationCommand &&
    obj.continuationItemRenderer.continuationEndpoint.continuationCommand.token
  ) {
    continuations.push(obj.continuationItemRenderer.continuationEndpoint.continuationCommand.token);
    return;
  }

  if (Array.isArray(obj)) {
    for (const item of obj) scanRenderersAndContinuations(item, videos, continuations);
  } else {
    for (const key of Object.keys(obj)) scanRenderersAndContinuations(obj[key], videos, continuations);
  }
}

function appendParsedVideos(renderers, allVideos, seenIds) {
  for (const r of renderers) {
    if (!r.videoId || seenIds.has(r.videoId)) continue;
    seenIds.add(r.videoId);

    const title =
      r.title && r.title.runs && r.title.runs[0]
        ? r.title.runs[0].text
        : r.title && r.title.simpleText
        ? r.title.simpleText
        : "İsimsiz Video";

    let durationMinutes = 30;
    if (r.lengthSeconds) {
      durationMinutes = Math.max(1, Math.round(parseInt(r.lengthSeconds, 10) / 60));
    } else if (r.lengthText && r.lengthText.simpleText) {
      durationMinutes = parseDurationTextToMinutes(r.lengthText.simpleText);
    }

    allVideos.push({
      index: allVideos.length + 1,
      videoId: r.videoId,
      title: decodeHtml(title),
      durationMinutes
    });
  }
}

exports.handler = async function (event) {
  const params = event.queryStringParameters || {};

  if (params.list) {
    const listId = params.list.trim();
    const start = Math.max(1, parseInt(params.start || "1", 10));
    const count = Math.min(20, Math.max(1, parseInt(params.count || "2", 10)));
    const targetNeeded = start - 1 + count;

    if (!/^[a-zA-Z0-9_-]+$/.test(listId)) {
      return { statusCode: 400, body: JSON.stringify({ error: "Geçersiz Playlist ID" }) };
    }

    try {
      const playlistUrl = `https://www.youtube.com/playlist?list=${listId}&hl=tr`;
      const response = await fetch(playlistUrl, { headers: HEADERS });
      const html = await response.text();

      const allVideos = [];
      const seenIds = new Set();

      const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
      const clientVerMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
      const apiKey = apiKeyMatch ? apiKeyMatch[1] : null;
      const clientVersion = clientVerMatch ? clientVerMatch[1] : "2.20241201.00.00";

      const jsonStr =
        extractBalancedJson(html, "var ytInitialData =") ||
        extractBalancedJson(html, 'window["ytInitialData"] =');

      let nextTokens = [];

      if (jsonStr) {
        try {
          const initialData = JSON.parse(jsonStr);
          const renderers = [];
          scanRenderersAndContinuations(initialData, renderers, nextTokens);
          appendParsedVideos(renderers, allVideos, seenIds);
        } catch (parseErr) {}
      }

      let pageLoops = 0;
      while (allVideos.length < targetNeeded && nextTokens.length > 0 && apiKey && pageLoops < 15) {
        pageLoops++;
        const token = nextTokens.shift();
        try {
          const browseRes = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${apiKey}`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "User-Agent": HEADERS["User-Agent"],
              "Accept-Language": HEADERS["Accept-Language"],
              "X-YouTube-Client-Name": "1",
              "X-YouTube-Client-Version": clientVersion
            },
            body: JSON.stringify({
              context: {
                client: {
                  hl: "tr",
                  gl: "TR",
                  clientName: "WEB",
                  clientVersion: clientVersion
                }
              },
              continuation: token
            })
          });

          if (!browseRes.ok) break;
          const browseJson = await browseRes.json();
          const moreRenderers = [];
          const moreTokens = [];
          scanRenderersAndContinuations(browseJson, moreRenderers, moreTokens);
          appendParsedVideos(moreRenderers, allVideos, seenIds);
          if (moreTokens.length > 0) {
            nextTokens.push(...moreTokens);
          }
        } catch (contErr) {
          break;
        }
      }

      const sliced = allVideos.slice(start - 1, start - 1 + count);

      return {
        statusCode: 200,
        headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
        body: JSON.stringify({
          listId,
          totalAvailable: allVideos.length,
          videos: sliced
        })
      };
    } catch (err) {
      return {
        statusCode: 500,
        body: JSON.stringify({ error: "Playlist çekilemedi", details: err.message })
      };
    }
  }

  const videoId = params.v;
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return { statusCode: 400, body: JSON.stringify({ error: "Geçersiz YouTube Video ID" }) };
  }

  try {
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}&hl=tr`;
    const response = await fetch(watchUrl, { headers: HEADERS });
    const html = await response.text();

    const lengthMatch = html.match(/"lengthSeconds":"(\d+)"/);
    const durationSeconds = lengthMatch ? parseInt(lengthMatch[1], 10) : null;
    const durationMinutes = durationSeconds ? Math.max(1, Math.round(durationSeconds / 60)) : null;

    let title = null;
    const titleMatch = html.match(/<title>(.*?) - YouTube<\/title>/);
    if (titleMatch && titleMatch[1]) {
      title = decodeHtml(titleMatch[1]);
    }

    return {
      statusCode: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
      body: JSON.stringify({ videoId, title, durationSeconds, durationMinutes })
    };
  } catch (err) {
    return {
      statusCode: 500,
      body: JSON.stringify({ error: "Video bilgisi çekilemedi", details: err.message })
    };
  }
};
