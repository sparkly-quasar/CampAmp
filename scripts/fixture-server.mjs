// Local stand-in pages for developing CampAmp without hitting bandcamp.com.
// They copy the *structure* Bandcamp's pages use (search results, release pages
// with data-tralbum), with made-up releases, generated artwork and test tones.
//
//   node scripts/fixture-server.mjs            # serves http://127.0.0.1:4876
//   CAMPAMP_FIXTURES=http://127.0.0.1:4876 npm run dev

import http from 'node:http';

const PORT = Number(process.env.PORT ?? 4876);
const ORIGIN = `http://127.0.0.1:${PORT}`;

const words = ['Night', 'Drive', 'Steel', 'Garden', 'Rain', 'Loop', 'Low', 'Tide', 'Sodium', 'Glow', 'Fog', 'Signal', 'Basement', 'Choir', 'Static', 'Bloom', 'Orbit', 'Cellar', 'Echo', 'Field'];
const artists = ['Kessler Ward', 'Mara Lind', 'Ostra', 'Pale Engine', 'Ruth & the Dials', 'Tamsin Oke', 'Halyard', 'Vesna K'];
const labels = ['Lowlight Records', 'Pressure Point', 'Self-released', 'Tidal Archive'];
const tagPool = ['dub techno', 'ambient', 'techno', 'minimal', 'electro', 'house', 'deep house', 'breaks', 'drone', 'jungle', 'downtempo', 'leftfield'];
const places = ['Berlin, Germany', 'Columbus, Ohio', 'Glasgow, UK', 'Lisbon, Portugal', 'Detroit, Michigan'];

function rng(seed) {
  // mulberry32
  let s = (seed * 2654435761) >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

const releases = Array.from({ length: 36 }, (_, i) => {
  const r = rng(i + 7);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const title = `${pick(words)} ${pick(words)}`;
  const kind = i % 5 === 4 ? 'track' : 'album';
  const slug = `${title.toLowerCase().replace(/\W+/g, '-')}-${i}`;
  const year = 2012 + Math.floor(r() * 14);
  const tags = [...new Set([pick(tagPool), pick(tagPool), pick(tagPool)])];
  const trackCount = kind === 'track' ? 1 : 3 + Math.floor(r() * 6);
  return {
    i,
    slug,
    kind,
    title,
    artist: pick(artists),
    label: pick(labels),
    location: pick(places),
    tags,
    date: new Date(Date.UTC(year, Math.floor(r() * 12), 1 + Math.floor(r() * 27))),
    price: i % 7 === 0 ? 0 : Math.round((1 + r() * 11) * 100) / 100,
    nyp: i % 6 === 0,
    tracks: Array.from({ length: trackCount }, (_, t) => ({
      title: kind === 'track' ? title : `${pick(words)} ${['Dub', 'Mix', 'Version', 'Study', 'Edit'][t % 5]}`,
      duration: 150 + Math.floor(r() * 300),
      streamable: !(i % 9 === 3 && t === 1)
    }))
  };
});

const pathOf = (rel) => `/${rel.kind}/${rel.slug}`;
const artUrl = (rel) => `${ORIGIN}/art/${rel.i}.svg`;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function page(title, body) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(title)}</title>
<style>
body{font:14px/1.45 Georgia,serif;margin:0;background:#fafaf7;color:#222}
header{padding:10px 24px;background:#e9e6dc;font:600 12px system-ui;letter-spacing:.05em}
main{padding:24px;max-width:980px;margin:auto}
a{color:#0b6f8d}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:22px}
.disc-item img{width:100%;aspect-ratio:1;display:block}
.disc-item .item-title{font-weight:700;margin-top:6px}
.disc-item .item-artist{color:#666;font-size:13px}
li.searchresult{display:flex;gap:16px;padding:14px 0;border-bottom:1px solid #ddd;list-style:none}
li.searchresult .art img{width:100px;height:100px}
.itemtype{font:600 10px system-ui;color:#888}
.heading{font-size:17px}
.subhead,.released,.tags{font-size:12.5px;color:#555}
#tralbumArt img{width:300px}
.tralbum-tags a.tag{display:inline-block;margin-right:6px}
.buyItem{margin:18px 0;padding:12px;border:1px solid #ccc;width:300px}
table{border-collapse:collapse;margin-top:12px}td{padding:4px 10px}
</style></head><body><header>CAMPAMP TEST FIXTURE · made-up releases for local development</header><main>${body}</main></body></html>`;
}

function card(rel) {
  return `<div class="disc-item"><a href="${pathOf(rel)}?from=discover"><img src="${artUrl(rel)}" alt="${esc(rel.title)}"></a>
<a href="${pathOf(rel)}?from=discover"><div class="item-title">${esc(rel.title)}</div></a><div class="item-artist">${esc(rel.artist)}</div></div>`;
}

function home() {
  return page('Discover (fixture)', `<h1>Discover</h1><p><a href="/search?q=night">Search "night"</a> · <a href="/search?q=dub">Search "dub"</a> · <a href="/fan-user">Fan page</a> · <a href="/login">Log in</a> · <a href="/logout">Log out</a></p>
<div class="grid">${releases.slice(0, 18).map(card).join('')}</div>`);
}

function search(q) {
  const term = q.toLowerCase();
  const hits = releases.filter((r) => [r.title, r.artist, ...r.tags].join(' ').toLowerCase().includes(term));
  const items = hits
    .map(
      (r) => `<li class="searchresult data-search">
  <a class="artcont" href="${pathOf(r)}?from=search"><div class="art"><img src="${artUrl(r)}"></div></a>
  <div class="result-info">
    <div class="itemtype">${r.kind.toUpperCase()}</div>
    <div class="heading"><a href="${pathOf(r)}?from=search&amp;search_item_id=${r.i}">${esc(r.title)}</a></div>
    <div class="subhead">${r.kind === 'track' ? `from ${esc(r.title)} ` : ''}by ${esc(r.artist)}</div>
    <div class="released">released ${r.date.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}</div>
    <div class="tags">tags: ${r.tags.join(', ')}</div>
    <div class="itemurl"><a href="${pathOf(r)}?from=search">${ORIGIN}${pathOf(r)}</a></div>
  </div></li>`
    )
    .join('');
  const artistRow = `<li class="searchresult data-search"><div class="result-info"><div class="itemtype">ARTIST</div><div class="heading"><a href="/">Some Artist</a></div></div></li>`;
  return page(`Search: ${q}`, `<h1>Results for “${esc(q)}”</h1><ul class="result-items">${artistRow}${items}</ul>`);
}

function release(rel) {
  const tralbum = {
    url: `${ORIGIN}${pathOf(rel)}`,
    item_type: rel.kind,
    artist: rel.artist,
    album_release_date: rel.date.toUTCString(),
    current: { title: rel.title, release_date: rel.date.toUTCString(), minimum_price: rel.price },
    trackinfo: rel.tracks.map((t, n) => ({
      title: t.title,
      track_num: n + 1,
      duration: t.duration,
      title_link: rel.kind === 'album' ? `/track/${rel.slug}-t${n + 1}` : null,
      file: t.streamable ? { 'mp3-128': `${ORIGIN}/stream/${rel.i}-${n}.wav?token=${Date.now()}` } : null
    }))
  };
  const ld = {
    '@context': 'https://schema.org',
    '@type': rel.kind === 'album' ? 'MusicAlbum' : 'MusicRecording',
    name: rel.title,
    byArtist: { name: rel.artist },
    publisher: { name: rel.label === 'Self-released' ? rel.artist : rel.label },
    datePublished: rel.date.toUTCString(),
    keywords: rel.tags,
    albumRelease: [{ offers: { price: rel.price, priceCurrency: 'USD' } }]
  };
  const others = releases.filter((r) => r.i !== rel.i && r.tags.some((t) => rel.tags.includes(t))).slice(0, 6);
  return page(`${rel.title} | ${rel.artist}`, `
<meta property="og:image" content="${artUrl(rel)}">
<script type="application/ld+json">${JSON.stringify(ld)}</script>
<script type="text/javascript" data-tralbum="${esc(JSON.stringify(tralbum))}" data-band="${esc(JSON.stringify({ name: ld.publisher.name }))}"></script>
<div id="name-section"><h2>${esc(rel.title)}</h2><h3>by <a href="/">${esc(rel.artist)}</a></h3></div>
<div id="band-name-location"><span class="location">${esc(rel.location)}</span></div>
<div id="tralbumArt"><img src="${artUrl(rel)}"></div>
<div class="buyItem"><h4><button id="buyAlbumLink">Buy Digital ${rel.kind === 'album' ? 'Album' : 'Track'}</button> $${rel.price}</h4>${rel.nyp ? '<span class="buyItemExtra buyItemNyp">name your price</span>' : ''}</div>
<table id="track_table">${rel.tracks.map((t, n) => `<tr><td>${n + 1}.</td><td><a href="/track/${rel.slug}-t${n + 1}">${esc(t.title)}</a></td><td>${Math.floor(t.duration / 60)}:${String(t.duration % 60).padStart(2, '0')}</td></tr>`).join('')}</table>
<div class="tralbum-tags">tags: ${rel.tags.map((t) => `<a class="tag" href="/search?q=${encodeURIComponent(t)}">${esc(t)}</a>`).join('')}</div>
<h3>If you like ${esc(rel.title)}, you may also like:</h3><div class="grid">${others.map(card).join('')}</div>`);
}

/** A release's tracks as the fan page lists them (signed in, every track you bought). */
function fanTracklist(rel) {
  return rel.tracks.map((t, n) => ({ id: rel.i * 100 + n, title: t.title, artist: rel.artist, track_number: n + 1, duration: t.duration }));
}

/** A purchase's download link, as your own collection page gives it (sale item p<5000+i>). */
const saleId = (rel) => 5000 + rel.i;
const downloadLink = (rel) => `${ORIGIN}/download?from=collection&payment_id=${7000 + rel.i}&sig=s${rel.i}&sitem_id=${saleId(rel)}`;
const redownloadUrls = (items) => Object.fromEntries(items.map((r) => [`p${saleId(r)}`, downloadLink(r)]));

/** The next items of a fan page, as its scripts fetch them: { items, tracklists, redownload_urls }. */
function fanItemsPart(tab, offset) {
  const items = FAN[tab].slice(offset, offset + BATCH);
  return {
    items: items.map((r) => ({
      item_url: `${ORIGIN}${pathOf(r)}`, tralbum_type: r.kind[0], tralbum_id: r.i, item_title: r.title, band_name: r.artist,
      sale_item_type: 'p', sale_item_id: saleId(r)
    })),
    tracklists: Object.fromEntries(items.map((r) => [`${r.kind[0]}${r.i}`, fanTracklist(r)])),
    ...(tab === 'collection' ? { redownload_urls: redownloadUrls(items) } : {}),
    more_available: offset + BATCH < FAN[tab].length
  };
}

// A fan page: the collection (or wishlist) tab shows a first batch, and
// "view all" plus scrolling loads the rest in batches, like Bandcamp's.
const FAN = { collection: releases.slice(0, 22), wishlist: releases.slice(24, 33) };
const BATCH = 6;

function fanItem(rel, n) {
  return `<li class="collection-item-container" data-tralbumid="${rel.i}" data-tralbumtype="${rel.kind === 'album' ? 'a' : 't'}">
  <div class="collection-item-art-container"><img class="collection-item-art" src="${artUrl(rel)}" width="140" height="140"></div>
  <div class="collection-title-details"><a class="item-link" href="${ORIGIN}${pathOf(rel)}?from=fanpage">
    <div class="collection-item-title">${esc(rel.title)}${n % 7 === 3 ? '<span class="gift"> (gift given)</span>' : ''}</div>
    <div class="collection-item-artist">by ${esc(rel.artist)}</div></a></div></li>`;
}

function fanPage(username, tab, own, signedIn) {
  const list = FAN[tab];
  const blob = {
    fan_data: { username, name: 'Fixture Fan', is_own_page: own },
    ...(signedIn ? { identities: { fan: { username: signedIn } } } : {}),
    collection_data: {
      item_count: FAN.collection.length,
      batch_size: BATCH,
      ...(own && tab === 'collection' ? { redownload_urls: redownloadUrls(list.slice(0, BATCH)) } : {})
    },
    wishlist_data: { item_count: FAN.wishlist.length, batch_size: BATCH },
    tracklists: { [tab]: Object.fromEntries(list.slice(0, BATCH).map((r) => [`${r.kind[0]}${r.i}`, fanTracklist(r)])) },
    item_cache: {
      [tab]: Object.fromEntries(
        list.slice(0, BATCH).map((r) => [
          `${r.kind[0]}${r.i}`,
          {
            tralbum_type: r.kind[0],
            tralbum_id: r.i,
            sale_item_type: 'p',
            sale_item_id: saleId(r),
            item_url: `${ORIGIN}${pathOf(r)}`,
            item_title: r.title,
            band_name: r.artist,
            item_art_url: artUrl(r),
            [tab === 'collection' ? 'purchased' : 'added']: new Date(Date.UTC(2024, 0, 1 + r.i)).toUTCString()
          }
        ])
      )
    }
  };
  const all = list.map((r, n) => fanItem(r, n));
  const tabLink = (t) => `<li data-tab="${t}"><a href="/${username}${t === 'wishlist' ? '/wishlist' : ''}">${t} <span class="count">${FAN[t].length}</span></a></li>`;
  return page(`${username}'s ${tab} (fixture)`, `
<div id="pagedata" data-blob="${esc(JSON.stringify(blob))}"></div>
<h1>${esc(username)}</h1>
<ul id="grid-tabs">${tabLink('collection')}${tabLink('wishlist')}</ul>
<div id="${tab}-items"><ol class="collection-grid">${all.slice(0, BATCH).join('')}</ol>
<button class="show-more">view all ${list.length} items</button></div>
<div style="height:120px"></div>
<template id="rest">${all.slice(BATCH).join('')}</template>
<script>
  const grid = document.querySelector('#${tab}-items .collection-grid');
  const rest = [...document.getElementById('rest').content.children];
  let expanded = false, loading = false;
  document.querySelector('.show-more').addEventListener('click', (e) => { expanded = true; e.target.style.display = 'none'; loadMore(); });
  let offset = ${BATCH};
  function loadMore() {
    if (loading || !rest.length) return;
    loading = true;
    // Like Bandcamp's page: fetch the next items (with their track lists), then show them.
    fetch('/api/fancollection/1/${tab}_items', { method: 'POST', body: JSON.stringify({ older_than_token: offset, count: ${BATCH} }) })
      .then((r) => r.json())
      .then(() => { offset += ${BATCH}; rest.splice(0, ${BATCH}).forEach((li) => grid.append(li)); loading = false; });
  }
  window.addEventListener('scroll', () => {
    if (expanded && window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 200) loadMore();
  });
</script>`);
}

// Playlists on a fan's Playlists tab, like Bandcamp's: tracks you own, read from
// #PlaylistPage[data-blob] → appData.tracklist. A long one holds only its first
// part in the page (nextCursor set), as Bandcamp's do.
function playlistTracks(list) {
  return list.map(([rel, n]) => {
    const t = rel.tracks[n];
    const fromAlbum = rel.kind === 'album';
    return {
      id: rel.i * 100 + n,
      title: t.title,
      artistName: rel.artist,
      url: `${ORIGIN}${fromAlbum ? `/track/${rel.slug}-t${n + 1}` : pathOf(rel)}`,
      album: fromAlbum ? { id: rel.i, title: rel.title, url: `${ORIGIN}${pathOf(rel)}`, artId: 1000 + rel.i } : null,
      artId: 1000 + rel.i,
      duration: t.duration,
      streamUrl: `${ORIGIN}/stream/${rel.i}-${n}.wav`
    };
  });
}

const owned = FAN.collection;
const PLAYLISTS = {
  'late-night-set': { title: 'Late Night Set', isPrivate: false, tracks: playlistTracks([[owned[1], 0], [owned[4], 0], [owned[2], 1], [owned[9], 0], [owned[3], 0]]) },
  'dancing-crying': { title: 'Dancing & Crying', isPrivate: true, tracks: playlistTracks([[owned[0], 0], [owned[0], 2]]) },
  'long-one': {
    title: 'The Long One',
    isPrivate: false,
    // Bandcamp puts the first part in the page; its player fetches the rest as you scroll.
    onPage: 10,
    tracks: playlistTracks(owned.filter((r) => r.kind === 'album').flatMap((r) => r.tracks.map((_, n) => [r, n])).slice(0, 30))
  }
};

const PAGE = 10;

/** What Bandcamp's player is sent for the next part of a playlist: { item_id, next_cursor }. */
function playlistPart(body) {
  const slug = Object.keys(PLAYLISTS)[Number(body.item_id) - 1];
  const p = PLAYLISTS[slug];
  if (!p) return undefined;
  const from = Number(String(body.next_cursor ?? '').replace('cursor-', '')) || 0;
  const tracks = p.tracks.slice(from, from + PAGE);
  const next = from + PAGE < p.tracks.length ? `cursor-${from + PAGE}` : null;
  return { tracklist: { itemType: 'playlist', tracks, nextCursor: next } };
}

function playlistPage(username, slug) {
  const p = PLAYLISTS[slug];
  const total = p.tracks.length;
  const onPage = p.onPage ?? total;
  const id = Object.keys(PLAYLISTS).indexOf(slug) + 1;
  const blob = {
    appData: {
      playlistId: id,
      title: p.title,
      isPrivate: p.isPrivate,
      tracklist: {
        itemType: 'playlist',
        title: p.title,
        description: 'Made in the fixture app',
        tracksSummary: { totalCount: total },
        nextCursor: total > onPage ? `cursor-${onPage}` : null,
        tracks: p.tracks.slice(0, onPage)
      }
    }
  };
  const row = (t) => `<li><a href="${t.url}?from=playlist">${esc(t.title)}</a> by ${esc(t.artistName)}</li>`;
  return page(`${p.title} | ${username} (fixture)`, `
<div id="PlaylistPage" data-blob="${esc(JSON.stringify(blob))}"></div>
<h1>${esc(p.title)}</h1><p>${p.isPrivate ? 'Private' : 'Public'} playlist by <a href="/${username}">${username}</a></p>
<ol id="tracks">${p.tracks.slice(0, onPage).map(row).join('')}</ol>
<div style="height:1400px"></div>
<script>
  // Like Bandcamp's player: near the end of the list, fetch the next part.
  let cursor = ${JSON.stringify(total > onPage ? `cursor-${onPage}` : null)}, busy = false;
  const list = document.getElementById('tracks');
  async function more() {
    if (!cursor || busy || window.innerHeight + window.scrollY < document.documentElement.scrollHeight - 1500) return;
    busy = true;
    const answer = await fetch('/api/player/2/player_data_web', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ item_type: 'playlist', item_id: ${id}, next_cursor: cursor }) }).then((r) => r.json());
    for (const t of answer.tracklist.tracks) list.insertAdjacentHTML('beforeend', '<li><a href="' + t.url + '?from=playlist">' + t.title + '</a> by ' + t.artistName + '</li>');
    cursor = answer.tracklist.nextCursor;
    busy = false;
  }
  window.addEventListener('scroll', more);
</script>`);
}

/** The Playlists tab: Bandcamp fills the list in after the page loads. */
function playlistsTab(username) {
  const items = Object.entries(PLAYLISTS)
    .map(([slug, p]) => `<li class="playlist-item"><a href="/${username}/playlist/${slug}"><span class="title">${esc(p.title)}</span></a> ${p.tracks.length} tracks</li>`)
    .join('');
  return page(`${username}'s playlists (fixture)`, `<h1>${username}: playlists</h1><ul id="playlists"></ul>
<script>setTimeout(() => { document.getElementById('playlists').innerHTML = ${JSON.stringify(items)}; }, 400);</script>`);
}

// ---------- downloads of what you bought ----------

const FORMATS = { flac: 'FLAC', 'mp3-320': 'MP3 320', wav: 'WAV' };

/** A purchase's download page: #pagedata → digital_items with a link per format, like Bandcamp's. */
function downloadPage(rel) {
  const downloads = Object.fromEntries(
    Object.keys(FORMATS).map((enc) => [enc, { url: `${ORIGIN}/download/${rel.kind}?enc=${enc}&id=${rel.i}&sig=f${rel.i}`, size_mb: `${(rel.tracks.length * 0.3).toFixed(1)}MB` }])
  );
  const blob = { digital_items: [{ title: rel.title, artist: rel.artist, item_type: rel.kind, downloads }] };
  return page(`Download ${rel.title} (fixture)`, `<div id="pagedata" data-blob="${esc(JSON.stringify(blob))}"></div>
<h1>${esc(rel.title)}</h1><p>by ${esc(rel.artist)}</p>
<select>${Object.values(FORMATS).map((f) => `<option>${f}</option>`).join('')}</select>`);
}

/** Bandcamp prepares a file before handing it over: albums say "not yet" the first time they're asked. */
const asked = new Set();
function statDownload(kind, id, enc) {
  const key = `${kind}-${id}-${enc}`;
  const ready = kind === 'track' || asked.has(key);
  asked.add(key);
  const body = ready
    ? { result: 'ok', download_url: `${ORIGIN}/file/${kind}/${id}.${kind === 'album' ? 'zip' : 'wav'}?enc=${enc}` }
    : { result: 'err', retry_url: `${ORIGIN}/statdownload/${kind}?id=${id}&enc=${enc}` };
  return `if ( window.Downloads ) { Downloads.statResult ( ${JSON.stringify(body)} ) };`;
}

const CRC = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buf) {
  let c = 0xffffffff;
  for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** A plain (stored) zip of { name, data } files. */
function zip(files) {
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of files) {
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(20, 4); entry.writeUInt16LE(20, 6); entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt32LE(crc, 16); entry.writeUInt32LE(data.length, 20); entry.writeUInt32LE(data.length, 24); entry.writeUInt16LE(nameBuf.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** What the file link hands over: a zip of the album named the way Bandcamp names them, or one track. */
function downloadFile(kind, id, enc) {
  const rel = releases.find((r) => r.i === id && r.kind === kind);
  if (!rel) return undefined;
  if (kind === 'track') return { name: `${rel.artist} - ${rel.title}.wav`, type: 'audio/wav', body: tone(`${rel.i}-0`) };
  const files = rel.tracks.map((t, n) => ({ name: `${rel.artist} - ${rel.title} - ${String(n + 1).padStart(2, '0')} ${t.title}.wav`, data: tone(`${rel.i}-${n}`) }));
  files.push({ name: 'cover.jpg', data: Buffer.from(art(rel.i)) });
  // The fixture's MP3 320 zips try to write outside their folder (first thing in the zip): CampAmp must refuse them.
  if (enc === 'mp3-320') files.unshift({ name: '../../escape-test.txt', data: Buffer.from('must not be written') });
  return { name: `${rel.artist} - ${rel.title}.zip`, type: 'application/zip', body: zip(files) };
}

function art(i) {
  const r = rng(i * 13 + 1);
  const h = Math.floor(r() * 360);
  const shapes = Array.from({ length: 6 }, () => `<circle cx="${Math.floor(r() * 300)}" cy="${Math.floor(r() * 300)}" r="${20 + Math.floor(r() * 120)}" fill="hsl(${(h + Math.floor(r() * 120)) % 360} 70% ${30 + Math.floor(r() * 40)}%)" opacity=".75"/>`).join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300" viewBox="0 0 300 300"><rect width="300" height="300" fill="hsl(${h} 45% 14%)"/>${shapes}</svg>`;
}

function tone(key) {
  const [i, n] = key.split('-').map(Number);
  const rate = 8000;
  const seconds = 20;
  const samples = rate * seconds;
  const buf = Buffer.alloc(44 + samples * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + samples * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34); buf.write('data', 36); buf.writeUInt32LE(samples * 2, 40);
  const freq = 180 + ((i * 7 + n * 3) % 12) * 40;
  for (let s = 0; s < samples; s++) {
    const env = Math.min(1, s / 400, (samples - s) / 400) * (0.5 + 0.5 * Math.sin((2 * Math.PI * s) / (rate / 2)));
    buf.writeInt16LE(Math.round(Math.sin((2 * Math.PI * freq * s) / rate) * 6000 * env), 44 + s * 2);
  }
  return buf;
}

http
  .createServer((req, res) => {
    const url = new URL(req.url ?? '/', ORIGIN);
    const send = (status, type, body) => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
      res.end(body);
    };
    let m;
    // A pretend sign-in: a cookie names the fan, and pages then say who is signed in, like Bandcamp's page data.
    const signedIn = /(?:^|;\s*)fixture_fan=([\w-]+)/.exec(req.headers.cookie ?? '')?.[1];
    if (url.pathname === '/login' || url.pathname === '/logout') {
      const as = url.pathname === '/login' ? url.searchParams.get('as') : null;
      if (url.pathname === '/logout' || as) {
        res.writeHead(302, {
          Location: as ? `/${as}` : '/',
          'Set-Cookie': as ? `fixture_fan=${encodeURIComponent(as)}; Path=/` : 'fixture_fan=; Path=/; Max-Age=0',
          'Cache-Control': 'no-store'
        });
        return res.end();
      }
      return send(200, 'text/html; charset=utf-8', page('Log in (fixture)', `<h1>Log in</h1>
<p>No password here: this is a made-up sign-in page for local development.</p>
<p><a id="login" href="/login?as=fan-user">Sign in as fan-user</a></p>`));
    }
    const html = (body) => {
      if (!signedIn || body.includes('id="pagedata"')) return send(200, 'text/html; charset=utf-8', body);
      const blob = esc(JSON.stringify({ identities: { fan: { username: signedIn } } }));
      return send(200, 'text/html; charset=utf-8', body.replace('<main>', `<main><div id="pagedata" data-blob="${blob}"></div>`));
    };
    if (url.pathname === '/') return html(home());
    if (url.pathname === '/search') return html(search(url.searchParams.get('q') ?? ''));
    if ((m = /^\/(fan-user|other-fan)(\/wishlist)?\/?$/.exec(url.pathname))) {
      return send(200, 'text/html; charset=utf-8', fanPage(m[1], m[2] ? 'wishlist' : 'collection', m[1] === 'fan-user', signedIn));
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        let json = {};
        try { json = JSON.parse(body || '{}'); } catch { /* empty */ }
        const fan = /^\/api\/fancollection\/1\/(collection|wishlist)_items$/.exec(url.pathname);
        const answer = fan ? fanItemsPart(fan[1], Number(json.older_than_token) || BATCH)
          : url.pathname === '/api/player/2/player_data_web' ? playlistPart(json) : undefined;
        if (!answer) return send(404, 'application/json', '{"error":true}');
        send(200, 'application/json', JSON.stringify(answer));
      });
      return;
    }
    if (url.pathname === '/download') {
      const rel = FAN.collection.find((r) => saleId(r) === Number(url.searchParams.get('sitem_id')));
      return rel ? send(200, 'text/html; charset=utf-8', downloadPage(rel)) : send(404, 'text/plain', 'Not found');
    }
    if ((m = /^\/statdownload\/(album|track)$/.exec(url.pathname))) {
      return send(200, 'text/javascript', statDownload(m[1], Number(url.searchParams.get('id')), url.searchParams.get('enc')));
    }
    if ((m = /^\/(?:download\/(album|track)|file\/(album|track)\/(\d+)\.(?:zip|wav))$/.exec(url.pathname))) {
      const file = downloadFile(m[1] ?? m[2], Number(m[3] ?? url.searchParams.get('id')), url.searchParams.get('enc'));
      if (!file) return send(404, 'text/plain', 'Not found');
      res.writeHead(200, { 'Content-Type': file.type, 'Content-Length': file.body.length, 'Content-Disposition': `attachment; filename="${file.name}"` });
      return res.end(file.body);
    }
    if ((m = /^\/(fan-user)\/playlists\/?$/.exec(url.pathname))) return html(playlistsTab(m[1]));
    if ((m = /^\/(fan-user)\/playlist\/([\w-]+)\/?$/.exec(url.pathname)) && PLAYLISTS[m[2]]) return html(playlistPage(m[1], m[2]));
    if ((m = /^\/art\/(\d+)\.svg$/.exec(url.pathname))) return send(200, 'image/svg+xml', art(Number(m[1])));
    if ((m = /^\/stream\/(\d+-\d+)\.wav$/.exec(url.pathname))) return send(200, 'audio/wav', tone(m[1]));
    if ((m = /^\/(album|track)\/([\w-]+)$/.exec(url.pathname.replace(/\/$/, '')))) {
      const direct = releases.find((r) => r.kind === m[1] && r.slug === m[2]);
      if (direct) return html(release(direct));
      const sub = /^(.*)-t(\d+)$/.exec(m[2]);
      const parent = sub && releases.find((r) => r.slug === sub[1]);
      if (parent) {
        const t = parent.tracks[Number(sub[2]) - 1];
        if (t) {
          const single = { ...parent, kind: 'track', slug: m[2], title: t.title, tracks: [t] };
          return html(release(single));
        }
      }
    }
    send(404, 'text/plain', 'Not found');
  })
  .listen(PORT, '127.0.0.1', () => console.log(`CampAmp fixtures on ${ORIGIN}`));
