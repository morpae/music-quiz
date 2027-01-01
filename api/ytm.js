const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

function buildContext() {
  return {
    client: {
      clientName: "WEB_REMIX",
      clientVersion: "1.20241118.01.00",
      hl: "es",
      gl: "ES"
    }
  };
}

async function postYtm(endpoint, body) {
  const res = await fetch(`https://music.youtube.com/youtubei/v1/${endpoint}?prettyPrint=false`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=UTF-8",
      "User-Agent": UA,
      "Origin": "https://music.youtube.com"
    },
    body: JSON.stringify(body)
  });
  if (!res.ok) return null;
  return res.json();
}

function collectRenderers(node, out = []) {
  if (!node || typeof node !== "object") return out;
  if (Array.isArray(node)) {
    for (const item of node) collectRenderers(item, out);
    return out;
  }
  if (node.musicResponsiveListItemRenderer) {
    out.push(node.musicResponsiveListItemRenderer);
  }
  for (const val of Object.values(node)) {
    collectRenderers(val, out);
  }
  return out;
}

function flexText(r, colIdx) {
  const runs = r?.flexColumns?.[colIdx]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
  if (!Array.isArray(runs)) return "";
  return runs.map(x => x.text || "").join("").trim();
}

function firstRunArtist(r, colIdx) {
  const runs = r?.flexColumns?.[colIdx]?.musicResponsiveListItemFlexColumnRenderer?.text?.runs;
  if (!Array.isArray(runs)) return "";
  let out = "";
  for (const run of runs) {
    const t = run.text || "";
    if (t.includes("•") || /^\d+:\d+$/.test(t.trim())) break;
    out += t;
  }
  return out.trim();
}

function thumbUrl(r) {
  const arr = r?.thumbnail?.musicThumbnailRenderer?.thumbnail?.thumbnails;
  return Array.isArray(arr) && arr.length ? (arr[arr.length - 1].url || "") : "";
}

function browseIdOf(r) {
  return r?.navigationEndpoint?.browseEndpoint?.browseId || "";
}

function videoIdOf(r) {
  return r?.playlistItemData?.videoId
    || r?.overlay?.musicItemThumbnailOverlayRenderer?.content?.musicPlayButtonRenderer?.playNavigationEndpoint?.watchEndpoint?.videoId
    || "";
}

function isCollaboration(artist, title) {
  const a = (artist || "").toLowerCase();
  const t = (title || "").toLowerCase();
  const markers = ["feat.", "feat ", "ft.", "ft ", "featuring", " & ", ", ", " x ", " y ", " with ", "(con "];
  return markers.some(m => a.includes(m) || t.includes(m));
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function cleanArtistName(artist) {
  return (artist || "")
    .replace(/\s*-\s*Topic$/i, "")
    .replace(/\s*VEVO$/i, "")
    .replace(/\s*Official$/i, "")
    .trim();
}

async function enrichTrack(song) {
  try {
    const cleanArtist = cleanArtistName(song.artist);
    const primaryToken = cleanArtist.toLowerCase().split(/[,&x(]/)[0].trim().split(/\s+/)[0] || "";
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3800);
    const res = await fetch(
      `https://itunes.apple.com/search?term=${encodeURIComponent(cleanArtist + " " + song.title)}&entity=song&limit=15&country=ES`,
      { signal: ctrl.signal }
    );
    clearTimeout(t);
    if (res.ok) {
      const data = await res.json();
      let minYear = null;
      for (const it of (data?.results || [])) {
        const itArtist = (it.artistName || "").toLowerCase();
        const itTrack = (it.trackName || "").toLowerCase();
        if (itArtist.includes("karaoke") || itArtist.includes("tribute") || itTrack.includes("karaoke")) continue;
        if (primaryToken && !itArtist.includes(primaryToken)) continue;
        if (it.releaseDate && it.releaseDate.length >= 4) {
          const y = parseInt(it.releaseDate.slice(0, 4), 10);
          if (!isNaN(y) && y >= 1950 && y <= 2026) {
            if (minYear === null || y < minYear) minYear = y;
          }
        }
        if (isCollaboration(it.artistName, it.trackName)) {
          song.isGroup = true;
        }
      }
      if (minYear !== null) song.year = minYear;
    }
  } catch {}
}

async function resolveVideoId(query) {
  // 1. YTM songs search
  try {
    const data = await postYtm("search", {
      context: buildContext(),
      query,
      params: "EgWKAQIIAWoKEAkQBRAKEAMQBA%3D%3D"
    });
    const m = JSON.stringify(data || {}).match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (m) return m[1];
  } catch {}
  // 2. YTM unfiltered search
  try {
    const data = await postYtm("search", { context: buildContext(), query });
    const m = JSON.stringify(data || {}).match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
    if (m) return m[1];
  } catch {}
  // 3. YouTube web fallback
  try {
    const res = await fetch(`https://www.youtube.com/results?search_query=${encodeURIComponent(query + " official audio")}`, {
      headers: { "User-Agent": UA }
    });
    if (res.ok) {
      const html = await res.text();
      const m = html.match(/"videoId":"([a-zA-Z0-9_-]{11})"/);
      if (m) return m[1];
    }
  } catch {}
  return null;
}

export default async function handler(req, res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, OPTIONS");
  if (req.method === "OPTIONS") return res.status(200).end();

  const { action = "", q = "", id = "", name = "" } = req.query || {};

  try {
    if (action === "search") {
      const query = String(q).trim();
      if (!query) return res.status(200).json([]);

      // Direct playlist URL support
      const listMatch = query.match(/[?&]list=([a-zA-Z0-9_-]+)/);
      if (listMatch) {
        return res.status(200).json([{
          type: "playlist",
          title: "Playlist pegada por enlace",
          subtitle: "ID: " + listMatch[1],
          browseId: listMatch[1].startsWith("VL") ? listMatch[1] : ("VL" + listMatch[1]),
          thumb: ""
        }]);
      }

      const [artJson, plJson] = await Promise.all([
        postYtm("search", { context: buildContext(), query, params: "EgWKAQIgAWoKEAkQChADEAUQBA%3D%3D" }),
        postYtm("search", { context: buildContext(), query, params: "EgeKAQQoAEABagwQDhAKEAMQBBAJEAU%3D" })
      ]);

      const out = [];
      const seen = new Set();

      let addedA = 0;
      for (const r of collectRenderers(artJson)) {
        const bid = browseIdOf(r);
        const title = flexText(r, 0);
        const sub = flexText(r, 1);
        if (!bid || !title || seen.has("a:" + bid)) continue;
        seen.add("a:" + bid);
        out.push({ type: "artist", title, subtitle: sub || "Artista en YouTube Music", browseId: bid, thumb: thumbUrl(r) });
        if (++addedA >= 4) break;
      }

      let addedP = 0;
      for (const r of collectRenderers(plJson)) {
        const bid = browseIdOf(r);
        const title = flexText(r, 0);
        const sub = flexText(r, 1);
        if (!bid || !title || seen.has("p:" + bid)) continue;
        seen.add("p:" + bid);
        out.push({ type: "playlist", title, subtitle: sub || "Playlist de YouTube Music", browseId: bid, thumb: thumbUrl(r) });
        if (++addedP >= 10) break;
      }

      return res.status(200).json(out);
    }

    if (action === "playlist") {
      const rawId = String(id).trim();
      if (!rawId) return res.status(200).json([]);
      const browseId = rawId.startsWith("VL") ? rawId : ("VL" + rawId);
      const data = await postYtm("browse", { context: buildContext(), browseId });
      const seen = new Set();
      let songs = [];
      for (const r of collectRenderers(data)) {
        const vid = videoIdOf(r);
        const title = flexText(r, 0);
        const artist = firstRunArtist(r, 1);
        if (!vid || !title || !artist) continue;
        const cleanTitle = title.replace(/\s*\((Official[^)]*|Audio|Lyrics|Video[^)]*|Remaster[^)]*)\)/gi, "").trim() || title;
        const cleanArtist = cleanArtistName(artist);
        const key = (cleanArtist + "::" + cleanTitle).toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        songs.push({ title: cleanTitle, artist: cleanArtist, year: null, isGroup: isCollaboration(cleanArtist, title), videoId: vid, genre: "ytm" });
        if (songs.length >= 150) break;
      }
      songs = shuffle(songs).slice(0, 60);
      await Promise.all(songs.slice(0, 40).map(s => enrichTrack(s)));
      return res.status(200).json(songs);
    }

    if (action === "artist") {
      const artistName = cleanArtistName(String(name || q));
      if (!artistName) return res.status(200).json([]);
      const resIt = await fetch(`https://itunes.apple.com/search?term=${encodeURIComponent(artistName)}&entity=song&limit=150&country=ES`);
      const byTitle = new Map();
      if (resIt.ok) {
        const data = await resIt.json();
        const needle = artistName.toLowerCase();
        for (const it of (data.results || [])) {
          if (!it.trackName || !it.artistName) continue;
          const aLow = it.artistName.toLowerCase();
          if (aLow.includes("karaoke") || aLow.includes("tribute")) continue;
          if (!aLow.includes(needle) && !needle.includes(aLow)) continue;
          const clean = it.trackName.replace(/\s*[\(\[](Remaster[^)\]]*|Live[^)\]]*|Acoustic[^)\]]*|Radio Edit|Single Version|Bonus[^)\]]*|Deluxe[^)\]]*)[\)\]]/gi, "").trim() || it.trackName;
          const normKey = clean.toLowerCase();
          const year = (it.releaseDate && it.releaseDate.length >= 4) ? parseInt(it.releaseDate.slice(0, 4), 10) : null;
          const validYear = (year && !isNaN(year) && year >= 1950 && year <= 2026) ? year : null;
          if (byTitle.has(normKey)) {
            const existing = byTitle.get(normKey);
            if (validYear !== null && (existing.year === null || validYear < existing.year)) {
              existing.year = validYear;
            }
          } else if (byTitle.size < 80) {
            byTitle.set(normKey, {
              title: clean,
              artist: it.artistName,
              year: validYear,
              isGroup: isCollaboration(it.artistName, it.trackName),
              genre: "artista"
            });
          }
        }
      }
      return res.status(200).json(shuffle(Array.from(byTitle.values())));
    }

    if (action === "resolve") {
      const query = String(q).trim();
      if (!query) return res.status(200).json({ videoId: null });
      const videoId = await resolveVideoId(query);
      return res.status(200).json({ videoId });
    }

    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    return res.status(500).json({ error: String(e?.message || e) });
  }
}
