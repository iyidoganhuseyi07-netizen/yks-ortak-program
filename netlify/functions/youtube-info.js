const HEADERS = {
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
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
    .replace(/\u0026/g, "&");
}

function findPlaylistRenderers(obj, results = []) {
  if (!obj || typeof obj !== "object") return results;
  if (obj.playlistVideoRenderer) {
    results.push(obj.playlistVideoRenderer);
    return results;
  }
  if (Array.isArray(obj)) {
    for (const item of obj) findPlaylistRenderers(item, results);
  } else {
    for (const key of Object.keys(obj)) findPlaylistRenderers(obj[key], results);
  }
  return results;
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

exports.handler = async function (event) {
  const params = event.queryStringParameters || {};

  if (params.list) {
    const listId = params.list.trim();
    const start = Math.max(1, parseInt(params.start || "1", 10));
    const count = Math.min(20, Math.max(1, parseInt(params.count || "2", 10)));

    if (!/^[a-zA-Z0-9_-]+$/.test(listId)) {
      return { statusCode: 400, body: JSON.stringify({ error: "Geçersiz Playlist ID" }) };
    }

    try {
      const playlistUrl = `https://www.youtube.com/playlist?list=${listId}`;
      const response = await fetch(playlistUrl, { headers: HEADERS });
      const html = await response.text();

      let allVideos = [];

      const dataMatch = html.match(/var ytInitialData = (\{.*?\});<\/script>/);
      if (dataMatch) {
        try {
          const initialData = JSON.parse(dataMatch[1]);
          const renderers = findPlaylistRenderers(initialData);
          allVideos = renderers.map((r, idx) => {
            const videoId = r.videoId;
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
              index: idx + 1,
              videoId,
              title: decodeHtml(title),
              durationMinutes
            };
          });
        } catch (parseErr) {}
      }

      if (allVideos.length === 0) {
        const blockRegex = /"playlistVideoRenderer":\{"videoId":"([a-zA-Z0-9_-]{11})".*?"title":\{"runs":\[\{"text":"(.*?)"\}\].*?"lengthSeconds":"(\d+)"/g;
        let m;
        let idx = 1;
        while ((m = blockRegex.exec(html)) !== null) {
          allVideos.push({
            index: idx++,
            videoId: m[1],
            title: decodeHtml(m[2]),
            durationMinutes: Math.max(1, Math.round(parseInt(m[3], 10) / 60))
          });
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
    const watchUrl = `https://www.youtube.com/watch?v=${videoId}`;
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
