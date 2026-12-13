// Banger Radar storage - one JSON file, no database, no outside services.
// On Railway, attach a Volume mounted at /data so finds survive redeploys.
// (Without a volume, everything still works but resets on each deploy.)

const fs = require('fs');
const path = require('path');

const DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || (fs.existsSync('/data') ? '/data' : path.join(__dirname, 'data'));
const FILE = path.join(DIR, 'banger-radar.json');
const MAX_FINDS = 1500;
// Keep the site clean: finds and hunt reports older than this many days are deleted automatically.
const KEEP_DAYS = Number(process.env.KEEP_DAYS) || 5;

let db = { finds: {}, hunts: [] };

function load() {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    if (fs.existsSync(FILE)) db = { finds: {}, hunts: [], ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
    console.log(`[store] ${Object.keys(db.finds).length} finds loaded from ${FILE}`);
  } catch (e) {
    console.error('[store] could not load, starting empty:', e.message);
  }
  if (prune()) save();
  // Check once an hour so old finds disappear even when no hunt is running.
  setInterval(() => { if (prune()) save(); }, 60 * 60 * 1000).unref();
}

// Delete finds found more than KEEP_DAYS ago, and hunt reports that started more than KEEP_DAYS ago.
// Returns true if anything was removed.
function prune(now = Date.now()) {
  const cutoff = now - KEEP_DAYS * 24 * 60 * 60 * 1000;
  const old = t => { const ms = new Date(t).getTime(); return isFinite(ms) && ms < cutoff; };
  let removed = 0;
  for (const [id, f] of Object.entries(db.finds)) {
    if (old(f.foundAt || f.updatedAt)) { delete db.finds[id]; removed++; }
  }
  const before = db.hunts.length;
  db.hunts = db.hunts.filter(h => !old(h.startedAt || h.endedAt));
  removed += before - db.hunts.length;
  if (removed) console.log(`[store] pruned ${removed} finds/hunts older than ${KEEP_DAYS} days`);
  return removed > 0;
}

function flush() {
  clearTimeout(timer); timer = null;
  try {
    const tmp = FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db));
    fs.renameSync(tmp, FILE);
  } catch (e) { console.error('[store] flush failed:', e.message); }
}

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try {
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(db));
      fs.renameSync(tmp, FILE);
    } catch (e) { console.error('[store] save failed:', e.message); }
  }, 200);
}

function trim() {
  prune();
  const ids = Object.keys(db.finds);
  if (ids.length <= MAX_FINDS) return;
  ids.sort((a, b) => new Date(db.finds[a].updatedAt) - new Date(db.finds[b].updatedAt));
  for (const id of ids.slice(0, ids.length - MAX_FINDS)) delete db.finds[id];
}

module.exports = {
  load, save, flush, trim, prune, FILE, KEEP_DAYS,
  onVolume: () => DIR === '/data' || !!process.env.DATA_DIR || !!process.env.RAILWAY_VOLUME_MOUNT_PATH,
  get db() { return db; }
};
