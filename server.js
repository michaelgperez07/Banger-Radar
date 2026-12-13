// Banger Radar v3 - no Apify, no API keys to pay for.
// Claude hunts Instagram on the burner laptop and sends finds here.
// Zero dependencies: runs on Railway with `npm start`.

const http = require('http');
const fs = require('fs');
const path = require('path');
const store = require('./store');
const { demoFinds } = require('./demo');

const PORT = process.env.PORT || 3000;
const HUNT_KEY = process.env.HUNT_KEY || '';
const INDEX = path.join(__dirname, 'index.html');

// Hunt schedule (Eastern time). 30 minutes each, every day.
const SCHEDULE = {
  timezone: 'America/New_York',
  minutes: 30,
  weekday: ['07:00', '11:00', '15:00', '19:00', '23:00'],
  weekend: ['09:00', '13:00', '16:00', '19:00', '23:00']
};

const LABELS = ['super', 'banger', 'rising', 'cooled'];
const RANK = { cooled: 0, rising: 1, banger: 2, super: 3 };
const BURNERS = ['burner 1', 'burner 2', 'burner 3'];
const HOUR = 36e5, DAY = 24 * HOUR;

store.load();

// ---------- helpers ----------
const num = v => { const n = Number(String(v ?? '').replace(/[, ]/g, '')); return isFinite(n) && n >= 0 ? Math.round(n) : 0; };
const str = (v, max = 500) => (v == null ? '' : String(v)).trim().slice(0, max);
const list = (v, max = 6) => (Array.isArray(v) ? v : v ? String(v).split(/\n|;/) : []).map(x => str(x, 200)).filter(Boolean).slice(0, max);
const iso = v => { const t = new Date(v).getTime(); return isFinite(t) ? new Date(t).toISOString() : null; };
const shortcode = u => (String(u || '').match(/\/(?:p|reel|reels|tv)\/([\w-]+)/) || [])[1] || null;

function idFor(f) {
  if (f.id) return str(f.id, 80);
  const code = shortcode(f.url);
  if (code) return 'ig_' + code;
  return 'x_' + Buffer.from(str(f.url, 300)).toString('base64url').slice(0, 40);
}

// Clean one find coming from a hunt, and merge it with what we already have.
function upsert(raw, now) {
  if (!raw || !raw.url) return null;
  const id = idFor(raw);
  const old = store.db.finds[id];
  const label = LABELS.includes(String(raw.label).toLowerCase()) ? String(raw.label).toLowerCase() : (old?.label || 'rising');
  const burner = BURNERS.includes(String(raw.burner).toLowerCase()) ? String(raw.burner).toLowerCase() : str(raw.burner, 30);

  const f = {
    ...(old || {}),
    id,
    platform: ['instagram', 'facebook', 'tiktok'].includes(String(raw.platform).toLowerCase()) ? String(raw.platform).toLowerCase() : (old?.platform || 'instagram'),
    url: str(raw.url, 400),
    thumb: str(raw.thumb, 1500) || old?.thumb || '',
    product: str(raw.product, 120) || old?.product || 'Unnamed product',
    caption: str(raw.caption, 600) || old?.caption || '',
    handle: str(raw.handle, 60).replace(/^@/, '') || old?.handle || '',
    postedAt: iso(raw.postedAt) || old?.postedAt || null,
    pageStartedAt: iso(raw.pageStartedAt) || old?.pageStartedAt || null, // when the @page started posting (for the Newest page sort)
    views: num(raw.views) || old?.views || 0,
    likes: num(raw.likes) || old?.likes || 0,
    comments: num(raw.comments) || old?.comments || 0,
    shares: num(raw.shares) || old?.shares || 0,
    label,
    score: Math.min(100, num(raw.score)) || old?.score || 0,
    niche: str(raw.niche, 60) || old?.niche || '',
    audience: str(raw.audience, 200) || old?.audience || '',
    hook: str(raw.hook, 200) || old?.hook || '',
    why: str(raw.why, 800) || old?.why || '',
    variants: raw.variants ? list(raw.variants) : (old?.variants || []),
    saturation: str(raw.saturation, 200) || old?.saturation || '',
    us: str(raw.us, 200) || old?.us || '',
    query: str(raw.query, 120) || old?.query || '',
    burner: old?.burner || burner,
    lastBurner: burner || old?.lastBurner || '',
    foundAt: old?.foundAt || new Date(now).toISOString(),
    updatedAt: new Date(now).toISOString(),
  };
  f.history = [...(old?.history || []), { t: new Date(now).toISOString(), views: f.views, likes: f.likes, comments: f.comments, label }].slice(-12);
  if (old && RANK[label] > RANK[old.label] && label !== 'cooled' && old.label !== 'cooled') { f.upgradedAt = new Date(now).toISOString(); f.upgradedFrom = old.label; }
  store.db.finds[id] = f;
  return { id, isNew: !old, upgraded: !!f.upgradedAt && f.upgradedAt === f.updatedAt };
}

// A rising video that hasn't been updated in 24h and is over a day old has "cooled off".
function withLiveLabel(f, now) {
  const posted = new Date(f.postedAt || f.foundAt).getTime();
  if (f.label === 'rising' && now - new Date(f.updatedAt).getTime() > DAY && now - posted > DAY) return { ...f, label: 'cooled', autoCooled: true };
  return f;
}

function payload(demo) {
  const now = Date.now();
  const finds = demo ? demoFinds(now) : Object.values(store.db.finds).map(f => withLiveLabel(f, now));
  const hunts = demo ? [] : store.db.hunts.slice(-150);   // demo hunts are made in the browser
  return {
    finds,
    hunts,
    schedule: SCHEDULE,
    demo: !!demo,
    server: { writesEnabled: !!HUNT_KEY, onVolume: store.onVolume(), total: Object.keys(store.db.finds).length }
  };
}

function sendJson(res, obj, code = 200) {
  res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
}
function readBody(req) {
  return new Promise(resolve => {
    let b = '';
    req.on('data', c => { b += c; if (b.length > 2e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve(null); } });
  });
}
function authed(req, res) {
  if (!HUNT_KEY) { sendJson(res, { ok: false, message: 'HUNT_KEY is not set on the server yet.' }, 503); return false; }
  if (req.headers['x-hunt-key'] !== HUNT_KEY) { sendJson(res, { ok: false, message: 'Wrong hunt key.' }, 403); return false; }
  return true;
}

// ---------- routes ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/finds' && req.method === 'GET') return sendJson(res, payload(url.searchParams.has('demo')));

    // Claude sends finds here after (or during) a hunt. Body: { finds: [ {...}, ... ] } or one find.
    if (url.pathname === '/api/finds' && req.method === 'POST') {
      if (!authed(req, res)) return;
      const body = await readBody(req);
      if (!body) return sendJson(res, { ok: false, message: 'Body must be JSON.' }, 400);
      const items = Array.isArray(body.finds) ? body.finds : Array.isArray(body) ? body : [body];
      const now = Date.now();
      const out = { ok: true, added: 0, updated: 0, upgraded: 0, skipped: 0 };
      for (const raw of items.slice(0, 200)) {
        const r = upsert(raw, now);
        if (!r) out.skipped++; else if (r.isNew) out.added++; else { out.updated++; if (r.upgraded) out.upgraded++; }
      }
      store.trim(); store.save();
      return sendJson(res, out);
    }

    // Remove a find (e.g. a mistake). Needs the hunt key.
    const del = url.pathname.match(/^\/api\/finds\/([\w-]+)$/);
    if (del && req.method === 'DELETE') {
      if (!authed(req, res)) return;
      const existed = !!store.db.finds[del[1]];
      delete store.db.finds[del[1]]; store.save();
      return sendJson(res, { ok: true, removed: existed });
    }

    // Hunt log: Claude reports each hunt (and can report again to update the same slot).
    // Body: { slot:"2026-11-28 07:00", status:"done"|"failed"|"running", reason, startedAt, endedAt,
    //         looked, products, notProducts, skipped, liked, bangers, rising, upgraded, switches, burners:[], notes }
    if (url.pathname === '/api/hunt' && req.method === 'POST') {
      if (!authed(req, res)) return;
      const b = await readBody(req);
      if (!b) return sendJson(res, { ok: false, message: 'Body must be JSON.' }, 400);
      const slot = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(b.slot || '')) ? b.slot : '';
      const hunt = {
        slot,
        status: ['done', 'failed', 'running'].includes(b.status) ? b.status : 'done',
        reason: str(b.reason, 300),
        startedAt: iso(b.startedAt) || new Date().toISOString(),
        endedAt: iso(b.endedAt),
        looked: num(b.looked ?? b.checked), products: num(b.products), notProducts: num(b.notProducts), skipped: num(b.skipped),
        liked: num(b.liked), supers: num(b.supers), bangers: num(b.bangers), rising: num(b.rising), upgraded: num(b.upgraded), switches: num(b.switches),
        burners: list(b.burners, 6),
        notes: str(b.notes, 600),
        // optional extra detail (shown on the Hunts page when sent)
        searches: list(b.searches, 20),
        perBurner: (Array.isArray(b.perBurner) ? b.perBurner : []).slice(0, 6).map(x => ({
          burner: str(x && x.burner, 30), minutes: num(x && x.minutes), looked: num(x && x.looked), products: num(x && x.products),
          liked: num(x && x.liked), found: num(x && x.found) })),
        log: (Array.isArray(b.log) ? b.log : []).slice(0, 40).map(x => typeof x === 'string' ? { t: '', text: str(x, 200) } : { t: str(x && x.t, 10), text: str(x && x.text, 200) })
      };
      const i = slot ? store.db.hunts.findIndex(h => h.slot === slot) : -1;
      if (i >= 0) store.db.hunts[i] = { ...store.db.hunts[i], ...hunt, startedAt: store.db.hunts[i].startedAt || hunt.startedAt };
      else store.db.hunts.push(hunt);
      store.db.hunts = store.db.hunts.slice(-150);
      store.save();
      return sendJson(res, { ok: true });
    }

    if (url.pathname === '/health') return sendJson(res, { ok: true });

    if (url.pathname === '/' || url.pathname === '/index.html') {
      return fs.readFile(INDEX, (err, data) => {
        if (err) { res.writeHead(500); return res.end('Missing index.html'); }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
        res.end(data);
      });
    }
    res.writeHead(404); res.end('Not found');
  } catch (e) {
    console.error(e);
    sendJson(res, { ok: false, message: e.message }, 500);
  }
});

// Railway stops the old copy with SIGTERM on every deploy. Save and exit cleanly
// so it isn't reported as a crash and no finds are lost.
function shutdown(sig) {
  console.log(`[server] ${sig} received, saving and shutting down`);
  store.flush();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

server.listen(PORT, () => console.log(`Banger Radar running on port ${PORT}${HUNT_KEY ? '' : ' (HUNT_KEY not set: hunts cannot post yet)'}`));
