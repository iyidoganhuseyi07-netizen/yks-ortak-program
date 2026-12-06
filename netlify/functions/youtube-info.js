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
        if (depth === 0) return html.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function scanTree(obj, videos = [], tokens = []) {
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
    tokens.push(obj.continuationItemRenderer.continuationEndpoint.continuationCommand.token);
    return;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) scanTree(item, videos, tokens);
  } else {
    for (const key of Object.keys(obj)) scanTree(obj[key], videos, tokens);
  }
}

function parseItem(r) {
  const navIndex =
    r.navigationEndpoint &&
    r.navigationEndpoint.watchEndpoint &&
    typeof r.navigationEndpoint.watchEndpoint.index === "number"
      ? r.navigationEndpoint.watchEndpoint.index + 1
      : null;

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

  return {
    realIndex: navIndex,
    videoId: r.videoId,
    title: decodeHtml(title),
    durationMinutes
  };
}

exports.handler = async function (event) {
  const jsonHeaders = {
    "Content-Type": "application/json; charset=utf-8",
    "Access-Control-Allow-Origin": "*"
  };

  const params = event.queryStringParameters || {};

  if (params.list) {
    const listId = params.list.trim();
    const start = Math.max(1, parseInt(params.start || "1", 10));
    const count = Math.min(20, Math.max(1, parseInt(params.count || "2", 10)));
    const neededCount = start - 1 + count;

    if (!/^[a-zA-Z0-9_-]+$/.test(listId)) {
      return { statusCode: 400, headers: jsonHeaders, body: JSON.stringify({ error: "Geçersiz Playlist ID" }) };
    }

    try {
      const playlistUrl = `https://www.youtube.com/playlist?list=${listId}&hl=tr`;
      const pageRes = await fetch(playlistUrl, { headers: HEADERS });
      const html = await pageRes.text();

      const apiKeyMatch = html.match(/"INNERTUBE_API_KEY":"([^"]+)"/);
      const clientVerMatch = html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/);
      const apiKey = apiKeyMatch ? apiKeyMatch[1] : null;
      const clientVersion = clientVerMatch ? clientVerMatch[1] : "2.20241201.00.00";

      const allVideos = [];
      const seen = new Set();
      let tokens = [];

      const jsonStr =
        extractBalancedJson(html, "var ytInitialData =") ||
        extractBalancedJson(html, 'window["ytInitialData"] =');

      if (jsonStr) {
        try {
          const parsed = JSON.parse(jsonStr);
          const rawVideos = [];
          scanTree(parsed, rawVideos, tokens);
          for (const r of rawVideos) {
            if (!r.videoId || seen.has(r.videoId)) continue;
            seen.add(r.videoId);
            allVideos.push(parseItem(r));
          }
        } catch (e) {}
      }

      // 100 videodan uzun listeler için continuation sayfalarını takip et
      let loops = 0;
      while (allVideos.length < neededCount && tokens.length > 0 && apiKey && loops < 10) {
        loops++;
        const token = tokens.shift();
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
                client: { hl: "tr", gl: "TR", clientName: "WEB", clientVersion }
              },
              continuation: token
            })
          });
          if (!browseRes.ok) break;
          const browseJson = await browseRes.json();
          const moreVideos = [];
          const moreTokens = [];
          scanTree(browseJson, moreVideos, moreTokens);
          for (const r of moreVideos) {
            if (!r.videoId || seen.has(r.videoId)) continue;
            seen.add(r.videoId);
            allVideos.push(parseItem(r));
          }
          if (moreTokens.length > 0) tokens.push(...moreTokens);
        } catch (e) {
          break;
        }
      }

      if (allVideos.length >= start) {
        const videos = allVideos.slice(start - 1, start - 1 + count).map((v, i) => ({
          index: start + i,
          videoId: v.videoId,
          title: v.title,
          durationMinutes: v.durationMinutes
        }));

        return {
          statusCode: 200,
          headers: jsonHeaders,
          body: JSON.stringify({
            listId,
            totalAvailable: allVideos.length,
            videos
          })
        };
      }

      // Yedek katman: youtubei/v1/next
      if (apiKey) {
        const payload = {
          context: {
            client: { hl: "tr", gl: "TR", clientName: "WEB", clientVersion }
          },
          playlistId: listId,
          index: start - 1
        };
        if (allVideos.length > 0) payload.videoId = allVideos[0].videoId;

        const nextRes = await fetch(`https://www.youtube.com/youtubei/v1/next?key=${apiKey}`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "User-Agent": HEADERS["User-Agent"],
            "Accept-Language": HEADERS["Accept-Language"],
            "X-YouTube-Client-Name": "1",
            "X-YouTube-Client-Version": clientVersion
          },
          body: JSON.stringify(payload)
        });

        if (nextRes.ok) {
          const nextJson = await nextRes.json();
          const panelRaw = [];
          scanTree(nextJson, panelRaw, []);
          const panelSeen = new Set();
          const panelVideos = [];
          for (const r of panelRaw) {
            if (!r.videoId || panelSeen.has(r.videoId)) continue;
            panelSeen.add(r.videoId);
            panelVideos.push(parseItem(r));
          }

          if (panelVideos.length > 0) {
            const exactIdx = panelVideos.findIndex(v => v.realIndex === start);
            const sliceFrom = exactIdx !== -1 ? exactIdx : 0;
            const videos = panelVideos.slice(sliceFrom, sliceFrom + count).map((v, i) => ({
              index: start + i,
              videoId: v.videoId,
              title: v.title,
              durationMinutes: v.durationMinutes
            }));

            return {
              statusCode: 200,
              headers: jsonHeaders,
              body: JSON.stringify({
                listId,
                totalAvailable: Math.max(allVideos.length, panelVideos.length),
                videos
              })
            };
          }
        }
      }

      return {
        statusCode: 200,
        headers: jsonHeaders,
        body: JSON.stringify({
          listId,
          totalAvailable: allVideos.length,
          videos: []
        })
      };
    } catch (err) {
      return {
        statusCode: 500,
        headers: jsonHeaders,
        body: JSON.stringify({ error: "Playlist çekilemedi", details: err.message })
      };
    }
  }

  const videoId = params.v;
  if (!videoId || !/^[a-zA-Z0-9_-]{11}$/.test(videoId)) {
    return { statusCode: 400, headers: jsonHeaders, body: JSON.stringify({ error: "Geçersiz YouTube Video ID" }) };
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
      headers: jsonHeaders,
      body: JSON.stringify({ videoId, title, durationSeconds, durationMinutes })
    };
  } catch (err) {
    return {
      statusCode: 500,
      headers: jsonHeaders,
      body: JSON.stringify({ error: "Video bilgisi çekilemedi", details: err.message })
    };
  }
};
