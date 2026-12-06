// What a stand-in Mac is given (docs/multi-mac.md, "Standing in"): the hub's accounts and what
// signs them in, its list of Macs and its tunnel, read here on the hub and written out as a
// data folder on the Mac that stands in.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { serialize } = require('@seald-io/nedb/lib/model');

// The databases given, by their names in server/stores.js, and their files.
const DATABASES = { usersDB: 'users.db', sessionsDB: 'sessions.db', loginDevicesDB: 'login-devices.db', passkeysDB: 'passkeys.db', trustedDevicesDB: 'trusted-devices.db', userLifecycleTransitionsDB: 'user-lifecycle-transitions.db', pushSubscriptionsDB: 'push-subscriptions.db', pushPreferencesDB: 'push-preferences.db' };
const FILES = ['secrets.json', 'push-keys.json', 'members.json', 'security-log.json'];
const PUSH_KEYS = ['VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY', 'PUSH_SUBSCRIPTION_ENCRYPTION_KEY', 'PUSH_SUBSCRIPTION_HMAC_KEY'];
const SNAPSHOT_MAX = 1024 * 1024;

// A private file of this account, or null.
function readPrivate(file) {
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || (st.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && st.uid !== process.getuid())) return null;
    return fs.readFileSync(fd, 'utf8');
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch { /* closed */ } }
}
function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (!st.isDirectory()) throw new Error(`${dir} is not a folder`);
  fs.chmodSync(dir, 0o700);
}
// Written whole and flushed before it replaces the old.
function writePrivate(file, text) {
  privateDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try { fs.writeSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
  fs.renameSync(tmp, file);
}

// The hub's own-domain tunnel, from what the app wrote in cloudflared/: its id and
// credentials, when it serves this host name. Null for any other kind of connection.
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
function tunnelOf(home, hostname) {
  const dir = path.join(home, 'cloudflared');
  const yaml = readPrivate(path.join(dir, 'config.yml'));
  if (!yaml || !hostname) return null;
  const value = (key) => { const m = new RegExp(`^\\s*(?:- )?${key}:\\s*(.+?)\\s*$`, 'm').exec(yaml); if (!m) return null; try { return m[1].startsWith('"') ? JSON.parse(m[1]) : m[1]; } catch { return null; } };
  const id = value('tunnel'), file = value('credentials-file');
  if (value('hostname') !== hostname || !UUID.test(String(id)) || typeof file !== 'string' || path.dirname(file) !== dir) return null;
  return tunnelFrom({ id, credentials: readPrivate(file) });
}
// Rebuilt from its known fields, checked against the id.
function tunnelFrom(t) {
  let c; try { c = JSON.parse(t.credentials); } catch { return null; }
  if (!UUID.test(String(t.id)) || c?.TunnelID !== t.id || typeof c.AccountTag !== 'string' || !/^[0-9a-f]{32}$/.test(c.AccountTag) || typeof c.TunnelSecret !== 'string' || !/^[A-Za-z0-9+/=]{40,200}$/.test(c.TunnelSecret)) return null;
  return { id: t.id, credentials: JSON.stringify({ AccountTag: c.AccountTag, TunnelSecret: c.TunnelSecret, TunnelID: c.TunnelID }) };
}

// Everything given, and two sums of it: what must be sent at once when it changes, and what
// may wait (when a session was last used).
async function snapshot({ stores, data, home, origin }) {
  const hostname = origin.startsWith('https://') ? new URL(origin).hostname : '';
  const tunnel = tunnelOf(home, hostname);
  if (!tunnel) return null;
  const databases = {}, steady = {};
  for (const [name, file] of Object.entries(DATABASES)) {
    const rows = await new Promise((ok, no) => stores[name].find({}, (e, r) => (e ? no(e) : ok(r))));
    rows.sort((a, b) => (String(a._id) < String(b._id) ? -1 : 1));
    databases[file] = rows.map(serialize);
    steady[file] = rows.map(({ lastSeen, expiresAt, lastUsedAt, lastUsed, ...rest }) => serialize(rest));
  }
  const files = {};
  for (const f of FILES) { const text = readPrivate(path.join(data, f)); if (text !== null) files[f] = text; }
  if (!files['secrets.json'] || !files['push-keys.json'] || !databases['users.db'].length) return null;
  const state = { origin, tunnel, databases, files };
  const sum = (o) => crypto.createHash('sha256').update(JSON.stringify(o)).digest('hex');
  const steadyFiles = { ...files, 'security-log.json': undefined };
  return { state, size: JSON.stringify(state).length, sum: sum(state), steady: sum([origin, tunnel, steady, steadyFiles]) };
}

// What came from the hub, checked: known names only, each line one JSON object.
function checkState(s) {
  let url; try { url = new URL(s.origin); } catch { return null; }
  if (url.protocol !== 'https:' || url.origin !== s.origin) return null;
  const tunnel = s.tunnel && tunnelFrom(s.tunnel);
  if (!tunnel || !s.databases || !s.files) return null;
  const databases = {}, files = {};
  for (const f of Object.values(DATABASES)) {
    const lines = s.databases[f] ?? [];
    if (!Array.isArray(lines)) return null;
    for (const l of lines) { if (typeof l !== 'string' || /[\n\r]/.test(l)) return null; try { const o = JSON.parse(l); if (!o || typeof o !== 'object' || Array.isArray(o)) return null; } catch { return null; } }
    databases[f] = lines;
  }
  for (const f of FILES) { if (s.files[f] === undefined) continue; if (typeof s.files[f] !== 'string') return null; try { JSON.parse(s.files[f]); } catch { return null; } files[f] = s.files[f]; }
  // Rebuilt from their known fields: server/start.js puts what these hold in its environment.
  try {
    const jwt = JSON.parse(files['secrets.json']).jwt;
    if (!/^[0-9a-f]{64}$/.test(jwt)) return null;
    files['secrets.json'] = JSON.stringify({ jwt });
    const push = JSON.parse(files['push-keys.json']), own = {};
    for (const k of PUSH_KEYS) { if (typeof push[k] !== 'string' || !/^[A-Za-z0-9+/=_-]{20,200}$/.test(push[k])) return null; own[k] = push[k]; }
    files['push-keys.json'] = JSON.stringify(own);
  } catch { return null; }
  return { origin: s.origin, tunnel, databases, files };
}

// Written out as a server's data folder, fresh.
function writeData(dir, state) {
  fs.rmSync(dir, { recursive: true, force: true });
  privateDir(dir); privateDir(path.join(dir, 'db')); privateDir(path.join(dir, 'audit'));
  for (const [f, lines] of Object.entries(state.databases)) writePrivate(path.join(dir, 'db', f), lines.length ? lines.join('\n') + '\n' : '');
  for (const [f, text] of Object.entries(state.files)) writePrivate(path.join(dir, f), text);
}
// The sign-ins ended in that folder since: those given and no longer there. A row only ran out
// is not one: the hub lets that go by itself.
function endedSessions(dir, state, now = Date.now()) {
  const hashes = (lines) => { const m = new Map(); for (const l of lines) { let o; try { o = JSON.parse(l); } catch { continue; } if (o.$$deleted) m.delete(o._id); else if (o._id) m.set(o._id, o); } return m; };
  const text = readPrivate(path.join(dir, 'db', 'sessions.db'));
  if (text === null) return [];
  const left = hashes(text.split('\n').filter(Boolean)), out = [];
  for (const [id, row] of hashes(state.databases['sessions.db'])) if (!left.has(id) && /^[0-9a-f]{64}$/.test(row.tokenHash) && Number(row.expiresAt?.$$date) > now) out.push(row.tokenHash);
  return out;
}

module.exports = { snapshot, checkState, writeData, endedSessions, readPrivate, writePrivate, privateDir, tunnelOf, SNAPSHOT_MAX, DATABASES };
