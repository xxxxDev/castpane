// Remote: this Mac's screen in the web app, and the admin's clicks and keys back to it.
// Castpane.app's capture core captures and encodes the screen and posts the input; it
// alone holds Screen Recording and Accessibility, never this server. It listens on a
// Unix socket in the app's folder ($CASTPANE_HOME/host.sock, 0600 in a 0700 folder),
// and only a connection that first sends the token in host.token (0600) beside it gets
// anything. This server never starts the capture core: when the socket is not there,
// the page is told Castpane is not running. It signs the admin in, asks for their
// passkey, or their password (and two-step code), once for a pass that lasts a few
// hours, and relays between the page and the capture core.
//
// Page ⇄ server, over /remote: text frames are JSON both ways, binary frames are video
// from the capture core ([flags][timestamp µs: 8 bytes][H.264 or HEVC Annex B]) passed on
// untouched. Server ⇄ capture core: [kind][length: 4 bytes BE][payload], kind 1 JSON,
// kind 2 video (docs/protocol.md).
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), net = require('node:net'), crypto = require('node:crypto');
const { WebSocketServer } = require('ws');
const jwt = require('jsonwebtoken');
const { resolveLivePrincipal } = require('./services/livePrincipal');
const { audit } = require('./services/audit');
const { resolveClientIp } = require('./services/clientIp');
const { sessionCookie } = require('./services/sessionCookie');
const { vetFromMember } = require('./members');
const { createDirect } = require('./directLink');

const HOME = () => process.env.CASTPANE_HOME || path.join(os.homedir(), 'Library', 'Application Support', 'Castpane');
const PASS_MS = 8 * 60 * 60 * 1000;
// What the page may ask of the capture core, and the fields each may carry
// (docs/protocol.md). A type not here closes the connection. A message of a known type
// is passed on rebuilt from its checked fields alone, anything else in it left behind;
// one whose fields are wrong (a type, a range, a key that is not a key) is dropped.
const unit = (v) => typeof v === 'number' && v >= 0 && v <= 1;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;
const bool = (v) => typeof v === 'boolean';
// Pixels a scroll may move at once, either way: a fast flick, a page of a wheel.
const SCROLL_MAX = 10000;
// A KeyboardEvent.code: KeyA, Digit1, ArrowLeft, F12, NumpadEnter, IntlBackslash, …
const KEY_CODE = /^[A-Z][A-Za-z0-9]{1,31}$/;
const MODS = new Set(['shift', 'ctrl', 'alt', 'meta']);
// The longest text typed at once, in UTF-16 units (the capture core takes 4000
// characters; the page sends text in pieces well below this).
const TEXT_MAX = 4000;
// The longest text put on the Mac's clipboard, in UTF-16 units (the capture core's limit).
const CLIPBOARD_MAX = 100000;
const at = (m) => (unit(m.x) && unit(m.y) ? { x: m.x, y: m.y } : null);
const none = () => ({});
const MESSAGES = {
  status: none, permissions: none,
  // keep: CastpaneOS's desk, the window made a size left so (a JSON true only).
  stop: (m) => (m.keep === true ? { keep: true } : {}),
  // Optional: thumbnails this wide (the cards of the apps), 320 when not given.
  list: (m) => (m.thumb === undefined ? {} : int(m.thumb, 160, 800) ? { thumb: m.thumb } : null),
  // Pictures of up to four windows (CastpaneOS's desk), each id once; optionally this wide.
  shots(m) {
    if (!Array.isArray(m.ids) || m.ids.length < 1 || m.ids.length > 4 || !m.ids.every((x) => int(x, 0, 0xffffffff)) || new Set(m.ids).size !== m.ids.length) return null;
    if (m.thumb !== undefined && !int(m.thumb, 160, 2400)) return null;
    return { ids: m.ids, ...(m.thumb !== undefined ? { thumb: m.thumb } : {}) };
  },
  ack: none, 'key-frame': none,
  start(m) {
    if ((m.kind !== 'display' && m.kind !== 'window') || !int(m.id, 0, 0xffffffff)) return null;
    const out = { kind: m.kind, id: m.id };
    // Each optional: the capture core has its own default.
    for (const [k, lo, hi] of [['maxWidth', 320, 3840], ['fps', 10, 60], ['bitrate', 500_000, 40_000_000]]) {
      if (m[k] === undefined) continue;
      if (!int(m[k], lo, hi)) return null;
      out[k] = m[k];
    }
    if (m.codec !== undefined) {
      if (m.codec !== 'h264' && m.codec !== 'hevc') return null;
      out.codec = m.codec;
    }
    // The Mac's pointer drawn in the picture or not: a boolean only.
    if (m.cursor !== undefined) {
      if (typeof m.cursor !== 'boolean') return null;
      out.cursor = m.cursor;
    }
    // sn: the page's number for this start, given back in its answer (docs/protocol.md).
    return m.sn !== undefined && int(m.sn, 1, 2 ** 31 - 1) ? { ...out, sn: m.sn } : out;
  },
  move: (m) => at(m),
  button(m) { const p = at(m); return p && int(m.b, 0, 2) && bool(m.down) ? { b: m.b, down: m.down, ...p } : null; },
  scroll(m) {
    const p = at(m), fine = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= SCROLL_MAX;
    return p && fine(m.dx) && fine(m.dy) ? { dx: m.dx, dy: m.dy, ...p } : null;
  },
  key(m) {
    if (typeof m.code !== 'string' || !KEY_CODE.test(m.code) || !bool(m.down)) return null;
    const mods = m.mods === undefined ? [] : m.mods;
    if (!Array.isArray(mods) || mods.length > MODS.size || !mods.every((x) => MODS.has(x)) || new Set(mods).size !== mods.length) return null;
    return { code: m.code, down: m.down, mods };
  },
  // Well-formed only: a lone surrogate cannot be written as JSON the capture core reads.
  text: (m) => (typeof m.s === 'string' && m.s.length >= 1 && m.s.length <= TEXT_MAX && m.s.isWellFormed() ? { s: m.s } : null),
  probe(m) { const p = at(m); return p && int(m.n, 0, 2 ** 31 - 1) ? { ...p, n: m.n } : null; },
  // n: the page's number for the request, given back in its answer (docs/protocol.md).
  'clipboard-get': (m) => numbered(m, {}),
  // The Mac's apps for the home (docs/protocol.md); an app started by its bundle id, which
  // the capture core starts only when it is one it lists; a window made the device's shape.
  apps: none, unfit: none,
  close: (m) => (int(m.id, 0, 0xffffffff) ? { id: m.id } : null),
  // A window put in the Dock; an app quit as ⌘Q would; the apps in the Mac's Dock.
  minimize: (m) => (int(m.id, 0, 0xffffffff) ? { id: m.id } : null),
  // A window brought out of the Dock on the Mac, with no picture of it (the whole screen's Dock).
  raise: (m) => (int(m.id, 0, 0xffffffff) ? { id: m.id } : null),
  // force: as Force Quit (no question asked, nothing saved).
  quit: (m) => (typeof m.bundle === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(m.bundle) && (m.force === undefined || bool(m.force)) ? { bundle: m.bundle, ...(m.force ? { force: true } : {}) } : null),
  dock: none,
  // A folder or file kept at the Dock's right, by its place in the dock answer's others
  // (the capture core reads the Dock again and opens only what it lists), or the Trash:
  // exactly one of the two, never a path (other fields dropped, as for every message).
  'dock-open'(m) {
    if (m.index !== undefined && m.trash !== undefined) return null;
    // With the name it had in the dock answer: the capture core opens it only if it is still
    // the one at that place.
    if (m.index !== undefined) return int(m.index, 0, 63) && typeof m.name === 'string' && m.name.length >= 1 && m.name.length <= 200 ? { index: m.index, name: m.name } : null;
    return m.trash === true ? { trash: true } : null;
  },
  icons: (m) => (Array.isArray(m.bundles) && m.bundles.length <= 40 && m.bundles.every((b) => typeof b === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(b)) ? { bundles: m.bundles } : null),
  // newWindow: a new window of the app (its ⌘N), a boolean only.
  launch: (m) => (typeof m.bundle === 'string' && /^[A-Za-z0-9._-]{1,200}$/.test(m.bundle) && (m.newWindow === undefined || typeof m.newWindow === 'boolean')
    ? { bundle: m.bundle, ...(m.newWindow === true ? { newWindow: true } : {}) } : null),
  fit: (m) => (int(m.id, 0, 0xffffffff) && int(m.width, 240, 8000) && int(m.height, 240, 8000) ? numbered(m, { id: m.id, width: m.width, height: m.height, ...(m.keep === true ? { keep: true } : {}) }) : null),
  // The Mac's password for its lock screen: passed on once, never logged or kept.
  unlock: (m) => (typeof m.s === 'string' && m.s.length >= 1 && m.s.length <= 256 && m.s.isWellFormed() ? { s: m.s } : null),
  'clipboard-set': (m) => (typeof m.s === 'string' && m.s.length >= 1 && m.s.length <= CLIPBOARD_MAX && m.s.isWellFormed() ? numbered(m, { s: m.s }) : null),
};
const FROM_PAGE = new Set(Object.keys(MESSAGES));
// A request's number, kept when the page gave one in range (absent or anything else: none, and
// the request goes on as a page from before would send it).
function numbered(m, fields) { return m.n !== undefined && int(m.n, 1, 2 ** 31 - 1) ? { ...fields, n: m.n } : fields; }
// The answer that a clipboard request came too soon, with that request's number when it had one.
const clipboardBusy = (clean) => (clean?.n ? { t: 'clipboard-busy', n: clean.n } : { t: 'clipboard-busy' });
// The message as passed on to the capture core: {t, …its checked fields}, or null when
// it is to be dropped. Only for a type in FROM_PAGE.
function fromPage(msg) {
  const fields = MESSAGES[msg.t](msg);
  return fields ? { t: msg.t, ...fields } : null;
}
// The largest frame accepted from the capture core.
const MAX_FRAME = 8 * 1024 * 1024;

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
// The same cookie parser as the rest of the app (services/sessionCookie.js).
const sessionToken = (req) => sessionCookie(req);
const notRunning = () => Object.assign(new Error('Castpane is not running'), { status: 503, code: 'NOT_RUNNING' });

// The token the capture core expects, read at each connection: the app writes it
// (0600) and may replace it when it restarts. Refused unless it is a plain file that
// only this account can read.
function readHostToken(home = HOME()) {
  const file = path.join(home, 'host.token');
  let st;
  try { st = fs.lstatSync(file); } catch { throw notRunning(); }
  if (!st.isFile() || (st.mode & 0o077) !== 0 || (typeof process.getuid === 'function' && st.uid !== process.getuid())) throw Object.assign(new Error('host.token must be a file only this account can read (0600)'), { status: 503, code: 'TOKEN_UNSAFE' });
  const token = fs.readFileSync(file, 'utf8').trim();
  if (!token || token.length > 512) throw Object.assign(new Error('host.token is empty'), { status: 503, code: 'TOKEN_UNSAFE' });
  return token;
}

// Whether the capture core's socket is there (the app is running and sharing).
function hostRunning(home = HOME()) {
  try { return fs.lstatSync(path.join(home, 'host.sock')).isSocket(); } catch { return false; }
}

// Passes: one per password or passkey check, for this admin and this sign-in only, in
// memory.
function createPasses({ ttl = PASS_MS, now = () => Date.now() } = {}) {
  const passes = new Map();
  const sweep = () => { for (const [k, p] of passes) if (p.expires <= now()) passes.delete(k); };
  return {
    issue(userId, token) { sweep(); for (const [k, p] of passes) if (p.userId === userId) passes.delete(k); const id = crypto.randomBytes(24).toString('hex'); passes.set(id, { userId, session: sha(token), expires: now() + ttl }); return { pass: id, expiresAt: new Date(now() + ttl).toISOString() }; },
    check(id, userId, token) { sweep(); const p = passes.get(String(id || '')); return !!p && p.userId === userId && p.session === sha(token) && p.expires > now(); },
    end(userId) { for (const [k, p] of passes) if (p.userId === userId) passes.delete(k); },
    endAll() { passes.clear(); },
    size: () => passes.size,
  };
}

function frame(kind, payload) { const h = Buffer.alloc(5); h[0] = kind; h.writeUInt32BE(payload.length, 1); return Buffer.concat([h, payload]); }

// A connection to the capture core. Nothing is started: no socket, not running.
function connectHost({ home = HOME() } = {}) {
  return new Promise((resolve, reject) => {
    const c = net.connect(path.join(home, 'host.sock'));
    c.once('connect', () => { c.removeAllListeners('error'); resolve(c); });
    c.once('error', () => reject(notRunning()));
  });
}

// The passes the routes issue and the socket checks, shared by both.
const sharedPasses = createPasses();

// members: server/members.js, the other Macs (docs/multi-mac.md), or null for this Mac alone.
// An address on Cloudflare's quick tunnels (a new name at each start), by its host name.
function quickTunnelOrigin(origin) {
  let host;
  try { host = new URL(origin).hostname.toLowerCase().replace(/\.$/, ''); } catch { return true; }
  return host === 'trycloudflare.com' || host.endsWith('.trycloudflare.com');
}
function installRemoteRoutes(app, { verifyToken, auth = require('./controllers/authController'), passes = sharedPasses, home = HOME, members = null, standingIn = null, publicOrigin = () => require('./siteConfig').publicOrigin(), connectionOf = () => require('./services/clientIp').connectionMode(), trustedOf = () => require('./services/trustedDevices').sharedTrustedDevices(), usersOf = () => require('./stores').usersDB } = {}) {
  const trust = require('./services/trustedDevices');
  const { isHttpsRequest } = require('./middlewares/requestGuards');
  const setTrustCookie = (req, res, value, expiresAt) => res.cookie(trust.COOKIE, value, trust.cookieOptions(isHttpsRequest(req), Math.max(0, expiresAt - Date.now())));
  const clearTrustCookie = (req, res) => res.clearCookie(trust.COOKIE, trust.cookieOptions(isHttpsRequest(req)));
  const trustCookie = (req) => (typeof req.cookies?.[trust.COOKIE] === 'string' ? req.cookies[trust.COOKIE] : '');
  // The admin's passkey, or their password (and two-step code), asked again: false when
  // it was refused (the answer is sent).
  // How the admin was asked again: a passkey sent either way, or the password. Read once it
  // was accepted.
  const sent = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const viaOf = (req) => (req.body?.passkey || sent(req.body?.adminPasskey) ? 'passkey' : 'password');
  async function againOrRefused(req, res, purpose) {
    if (req.body?.passkey) {
      try { await auth.adminPasskeyAgain(req, res, req.body.passkey, 'remote'); return true; } catch (e) { if (!e.status) console.error('remote passkey:', e.message); res.status(e.status === 429 || e.status === 403 ? e.status : e.status ? 400 : 500).json({ message: 'Passkey not accepted', code: 'PASSKEY_REFUSED' }); return false; }
    }
    if (!(await auth.adminAgain(req, res, purpose, 'remote', { purpose: 'remote' }))) return false;
    auth.adminGranted(req, 'remote');
    return true;
  }
  const adminOnly = (req, res, next) => (req.role === 'admin' ? next() : res.status(403).json({ message: 'Admin only' }));
  const chain = [verifyToken, adminOnly, (req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); }];
  // The machines the page lists: this Mac, then the others that joined it.
  app.get('/api/remote/machines', ...chain, (req, res) => {
    const name = os.hostname().replace(/\.local$/, ''), running = hostRunning(home());
    // Standing in, each Mac keeps the name it has in the hub's list: the hub away, this one as
    // the member it is there.
    if (standingIn) {
      const here = { id: standingIn.self, name, local: false, online: true, running };
      const list = members.list();
      return res.json({ machines: [{ id: 'local', name: standingIn.hubName || 'Mac', local: false, online: false, running: false }, ...(list.some((m) => m.id === here.id) ? list.map((m) => (m.id === here.id ? here : m)) : [here, ...list])], canAdd: false, standingIn: { name, hubName: standingIn.hubName } });
    }
    res.json({ machines: [{ id: 'local', name, local: true, online: true, running }, ...(members ? members.list() : [])], canAdd: !!members });
  });
  if (members) {
    // A one-time code for another Mac to join with, and this hub's address for it. Only
    // with a stable HTTPS address: a member keeps it. A quick tunnel's address changes at
    // each start, so a member that joined by it would lose this Mac at the next one.
    app.post('/api/remote/members/code', ...chain, (req, res) => {
      const origin = publicOrigin();
      if (!origin.startsWith('https://') || connectionOf() === 'quick' || quickTunnelOrigin(origin)) return res.status(409).json({ message: 'This Mac needs its own HTTPS address first', code: 'NO_PUBLIC_ADDRESS' });
      const issued = members.code();
      audit({ source: 'members', action: 'code', username: req.username, ip: resolveClientIp(req) });
      res.json({ ...issued, hub: origin });
    });
    app.delete('/api/remote/members/:id', ...chain, (req, res) => {
      const id = String(req.params.id);
      const name = members.name(id);
      let removed; try { removed = members.remove(id); } catch (e) { return res.status(e.status || 500).json({ message: e.message }); }
      if (!removed) return res.status(404).json({ message: 'No such Mac' });
      audit({ source: 'members', action: 'remove', member: id, name, username: req.username, ip: resolveClientIp(req) });
      res.json({ ok: true });
    });
  }
  // The admin's own passkey instead of the password and code, when they have one.
  app.post('/api/remote/pass/passkey', ...chain, async (req, res, next) => { try { res.json((await auth.adminPasskeyStart(req, 'remote')) || { challenge: null }); } catch (e) { next(e); } });
  // A pass to open the stream: the admin's passkey, or their password and two-step code,
  // or a device this admin trusts (its cookie), which stays in date for the days set.
  app.post('/api/remote/pass', ...chain, async (req, res, next) => {
    try {
      if (req.body?.trusted === true) {
        const device = await trustedOf().use(req.userId, trustCookie(req));
        if (!device) { clearTrustCookie(req, res);return res.status(409).json({ message: 'This device is not trusted', code: 'NOT_TRUSTED' }); }
        setTrustCookie(req, res, trustCookie(req), device.expiresAt);
        const issued = passes.issue(req.userId, sessionToken(req) || req.headers.authorization || '');
        audit({ source: 'remote', action: 'pass', username: req.username, via: 'trusted', device: device.label, ip: resolveClientIp(req) });
        return res.json(issued);
      }
      if (req.body?.passkey) {
        try { await auth.adminPasskeyAgain(req, res, req.body.passkey, 'remote'); } catch (e) { if (!e.status) console.error('remote passkey:', e.message); return res.status(e.status || 500).json({ message: 'Passkey not accepted', code: 'PASSKEY_REFUSED' }); }
      } else {
        if (!(await auth.adminAgain(req, res, 'remote-open', 'remote', { purpose: 'remote' }))) return;
        auth.adminGranted(req, 'remote');
      }
      const issued = passes.issue(req.userId, sessionToken(req) || req.headers.authorization || '');
      audit({ source: 'remote', action: 'pass', username: req.username, via: viaOf(req), ip: resolveClientIp(req) });
      res.json(issued);
    } catch (e) { try { auth.adminKept(req); } catch { /* nothing granted */ } next(e); }
  });
  // This device, trusted or not, and for how long.
  app.get('/api/remote/trust', ...chain, async (req, res, next) => {
    try {
      const t = trustedOf(), device = await t.find(req.userId, trustCookie(req));
      res.json({ trusted: !!device, expiresAt: device ? new Date(device.expiresAt).toISOString() : null, days: await t.days() });
    } catch (e) { next(e); }
  });
  // Trust this device: asked again first, as for a pass.
  app.post('/api/remote/trust', ...chain, async (req, res, next) => {
    try {
      if (!(await againOrRefused(req, res, 'remote-trust'))) return;
      const t = trustedOf();
      await t.forget(trustCookie(req));
      const made = await t.trust(req.userId, req.headers['user-agent']);
      setTrustCookie(req, res, made.cookie, made.expiresAt);
      audit({ source: 'remote', action: 'trust', username: req.username, via: viaOf(req), ip: resolveClientIp(req) });
      res.json({ trusted: true, expiresAt: new Date(made.expiresAt).toISOString(), days: await t.days() });
    } catch (e) { try { auth.adminKept(req); } catch { /* nothing granted */ } next(e); }
  });
  // No longer trust this device.
  app.delete('/api/remote/trust', ...chain, async (req, res, next) => {
    try {
      await trustedOf().forget(trustCookie(req));
      clearTrustCookie(req, res);
      // A pass this device already got from its trust ends too, and with it a picture open now.
      passes.end(req.userId);
      audit({ source: 'remote', action: 'untrust', username: req.username, ip: resolveClientIp(req) });
      res.json({ trusted: false });
    } catch (e) { next(e); }
  });
  // The admin page: every trusted device, how long trust lasts, and removing them.
  app.get('/api/remote/trusted', ...chain, async (req, res, next) => {
    try {
      const t = trustedOf(), devices = await t.list(), users = usersOf();
      const names = {};
      for (const id of new Set(devices.map((d) => d.userId))) names[id] = await new Promise((ok) => users.findOne({ _id: id }, (e, u) => ok(u?.username || '')));
      res.json({ days: await t.days(), options: trust.DAYS, devices: devices.map(({ userId, ...d }) => ({ ...d, username: names[userId] || '' })) });
    } catch (e) { next(e); }
  });
  app.put('/api/remote/trusted/days', ...chain, async (req, res, next) => {
    try {
      const days = await trustedOf().setDays(req.body?.days);
      audit({ source: 'remote', action: 'trust-days', days, username: req.username, ip: resolveClientIp(req) });
      res.json({ days });
    } catch (e) { if (e.status === 400) return res.status(400).json({ message: e.message }); next(e); }
  });
  app.delete('/api/remote/trusted/:id', ...chain, async (req, res, next) => {
    try {
      const owner = await trustedOf().remove(req.params.id);
      if (!owner) return res.status(404).json({ message: 'No such device' });
      // A device found and removed here must not keep the pass it already got from its
      // trust: that account's passes end (its picture too; it is asked again).
      passes.end(owner);
      audit({ source: 'remote', action: 'untrust', device: String(req.params.id), username: req.username, ip: resolveClientIp(req) });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  app.delete('/api/remote/trusted', ...chain, async (req, res, next) => {
    try {
      await trustedOf().removeEvery();
      passes.endAll();
      clearTrustCookie(req, res);
      audit({ source: 'remote', action: 'untrust-all', username: req.username, ip: resolveClientIp(req) });
      res.json({ ok: true });
    } catch (e) { next(e); }
  });
  // Whether a pass the page kept is still good: a restart of the server ends them all, and
  // the page then opened the picture only to be sent back for the password.
  app.post('/api/remote/pass/check', ...chain, (req, res) => { res.json({ ok: passes.check(req.body?.pass, req.userId, sessionToken(req) || req.headers.authorization || '') }); });
  app.post('/api/remote/pass/end', ...chain, (req, res) => { passes.end(req.userId); res.json({ ok: true }); });
}

// onOpen({username, ip}): a viewer was let in (server/start.js tells the admins).
// signOut(userId, token): that sign-in ends, as when it is signed out from the
// account's device list (the app's "Stop sharing now").
function installRemote(server, { passes = sharedPasses, connect = connectHost, members = null, standingIn = null, tokenOf = readHostToken, onOpen = () => {}, tickMs = 5000, pingMs = 15000, secret = () => process.env.JWT_SECRET, principalOf = resolveLivePrincipal, allowedSocket = (req) => require('./siteConfig').isAllowedSocket(req), signOut = (userId, token) => require('./controllers/authController').endSession(userId, token) } = {}) {
  // A page's message is small, but for clipboard-set: 100 000 UTF-16 units, at most six
  // bytes each as JSON (\u0000), well within the capture core's 1 MiB frame.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  let auditMinute = 0, audited = 0; const mayAudit = () => { const m = Math.floor(Date.now() / 60000); if (m !== auditMinute) { auditMinute = m; audited = 0; } return ++audited <= 30; };
  let current = null;
  // The last viewer let in, kept after their page or the capture core has gone: the
  // app's "Stop sharing now" and Pause close the capture core's side, which can reach
  // this server before the app's end-viewer call does, and the sign-in they watched
  // from must still be signed out then.
  let last = null;
  server.on('upgrade', async (req, socket, head) => {
    const url = new URL(req.url || '/', 'http://x');
    if (url.pathname === '/member' && members) return members.upgrade(req, socket, head);
    if (url.pathname !== '/remote') return;
    socket.on('error', () => {});
    let who;
    const reject = (status) => { if (who || mayAudit()) audit({ source: 'remote', path: '/remote', status, username: who?.username }); socket.end(`HTTP/1.1 ${status} Rejected\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    try {
      if (!allowedSocket(req)) return reject(403);
      const token = sessionToken(req); if (!token) return reject(401);
      let decoded; try { decoded = jwt.verify(token, secret()); } catch { return reject(401); }
      const principal = await principalOf(token, decoded.id); if (!principal) return reject(401);
      who = principal;
      if (principal.role !== 'admin') return reject(403);
      const pass = url.searchParams.get('pass');
      if (!passes.check(pass, principal.id, token)) return reject(403);
      // This Mac, or another that joined it.
      let machine = url.searchParams.get('machine') || 'local';
      if (standingIn) { if (machine === 'local') return reject(404); if (machine === standingIn.self) machine = 'local'; }
      if (machine !== 'local' && !members?.has(machine)) return reject(404);
      if (socket.destroyed) return;
      // The page's name for this connection, and the one of its own it follows when it connects
      // again by itself (docs/protocol.md): letters and digits, or none.
      const name = (k) => { const v = url.searchParams.get(k) || '';return /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : ''; };
      wss.handleUpgrade(req, socket, head, (ws) => serve(ws, { principal, token, pass, machine, ip: resolveClientIp(req), page: name('page'), was: name('was') }));
    } catch (e) { reject(e.status || 500); }
  });

  async function serve(ws, { principal, token, pass, machine = 'local', ip, page = '', was = '' }) {
    // A page connecting again by itself (its direct link gone, back in sight) after another page
    // took over from it: not taken back. It is told as the one replaced is.
    if (was && current && current.page !== was) {
      try { ws.send(JSON.stringify({ t: 'closed', reason: 'replaced' })); ws.close(); } catch { /* gone */ }
      return;
    }
    // One viewer at a time: a new page takes over from the last one.
    if (current) current.close('replaced');
    let host = null, closed = false, timer = null, dropping = false, video = 0, checking = false, direct = null;
    const started = Date.now();
    const member = machine !== 'local';
    const me = { close: (reason) => close(reason), page, username: principal.username, userId: principal.id, token, since: new Date(started).toISOString(), ...(member ? { machine: members.name(machine) } : {}) };
    const seen = { userId: principal.id, token };
    current = me; last = seen;
    const sendJson = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
    // To the page: by the direct link once it is open (server/directLink.js), else its socket.
    const pending = () => (direct?.open ? direct.buffered() : ws.bufferedAmount);
    const out = (kind, data) => {
      if (direct?.open && direct.send(kind, data)) return;
      if (ws.readyState === 1) { if (kind === 2) ws.send(data, { binary: true }); else ws.send(data); }
    };
    function close(reason = 'closed') {
      if (closed) return;
      closed = true; clearInterval(timer); if (current === me) current = null;
      // A viewer who left by themselves is not signed out by a later Pause.
      if (reason.startsWith('page') && last === seen) last = null;
      try { direct?.close(); } catch { /* gone */ }
      try { host?.destroy(); } catch { /* gone */ }
      sendJson({ t: 'closed', reason }); try { ws.close(); } catch { /* gone */ }
      audit({ source: 'remote', action: 'end', username: principal.username, reason, seconds: Math.round((Date.now() - started) / 1000), frames: video, ...(member ? { member: machine, machine: me.machine } : {}) });
    }
    audit({ source: 'remote', action: 'open', username: principal.username, ip, ...(member ? { member: machine, machine: me.machine } : {}) });
    try { onOpen({ username: principal.username, userId: principal.id, ip, at: started }); } catch (e) { console.error('remote: the open was not announced:', e.message); }
    ws.on('close', () => close('page left')); ws.on('error', () => close('page error'));
    // A page gone without a word (a phone off the network, behind a tunnel that keeps the
    // socket open) ends the session within a ping or two: the Mac is locked again then.
    let alive = true;
    const beat = setInterval(() => { if (closed) return clearInterval(beat); if (!alive) { clearInterval(beat); close('page gone'); try { ws.terminate(); } catch { /* gone */ } return; } alive = false; try { ws.ping(); } catch { /* closing */ } }, pingMs);
    beat.unref?.();
    ws.on('pong', () => { alive = true; });
    try {
      if (member) {
        // The member says hello to its own capture core with its own token.
        host = await members.connect(machine, principal.username);
        if (closed) { host.destroy(); return; }
      } else {
        const secretToken = tokenOf();
        host = await connect();
        if (closed) { host.destroy(); return; }
        host.write(frame(1, Buffer.from(JSON.stringify({ t: 'hello', token: secretToken }))));
      }
    } catch (e) {
      sendJson({ t: 'error', where: 'host', code: e.code || '', message: e.code === 'NOT_RUNNING' ? 'not-running' : 'host-unavailable' });
      return close('no host');
    }
    // The capture core's stream, kept in pieces until a whole frame is there, so a large
    // frame arriving in many pieces is joined once.
    let buf = Buffer.alloc(0), pieces = [], held = 0, need = 5;
    host.on('data', (d) => {
      pieces.push(d); held += d.length;
      if (held < need) return;
      buf = pieces.length === 1 ? pieces[0] : Buffer.concat(pieces, held); pieces = []; held = 0;
      need = 5;
      while (buf.length >= 5) {
        const n = buf.readUInt32BE(1); if (n > MAX_FRAME) return close('bad frame');
        if (buf.length < 5 + n) { need = 5 + n; break; }
        const kind = buf[0], payload = buf.subarray(5, 5 + n); buf = buf.subarray(5 + n);
        if (kind === 1) {
          // Another Mac's words are checked before the page sees them (server/members.js),
          // and it cannot pile them up behind a page that is not reading.
          if (member && pending() > 16 * 1024 * 1024) return close('page behind');
          const text = member ? vetFromMember(payload.toString('utf8')) : payload.toString('utf8');
          if (text !== null) out(1, text);
        }
        else if (kind === 2 && payload.length > 9) {
          // Behind on the page's side: drop until the next key frame, and ask for one, so
          // the picture never decodes from a frame it is missing.
          const key = (payload[0] & 1) === 1;
          if (pending() > 4 * 1024 * 1024) { if (!dropping) { dropping = true; host.write(frame(1, Buffer.from('{"t":"key-frame"}'))); } continue; }
          if (dropping && !key) continue;
          dropping = false; video++;
          out(2, payload);
        }
      }
      if (buf.length) { pieces = [buf]; held = buf.length; buf = Buffer.alloc(0); }
    });
    host.on('close', () => close('host closed')); host.on('error', () => close('host error'));
    let windowStart = Date.now(), count = 0, lastClipboard = 0, lastLarge = 0, lastUnlock = 0;
    ws.on('message', (raw, binary) => pageMessage(raw, binary, 'socket'));
    // The direct link, offered by the page over this socket and only for this Mac; its frames
    // and answers then go that way. A link that closes leaves the socket carrying everything,
    // from a key frame (frames on the way were lost).
    const keyFrame = () => { try { host?.write(frame(1, Buffer.from('{"t":"key-frame"}'))); } catch { /* gone */ } };
    function signal(msg, via) {
      if (msg.t === 'echo' && !(member && via === 'socket')) {
        // A round trip measured by the page, answered the way it came.
        if (!Number.isSafeInteger(msg.n)) return;
        const answer = JSON.stringify({ t: 'echo', n: msg.n });
        return via === 'direct' ? direct?.send(1, answer) : sendJson({ t: 'echo', n: msg.n });
      }
      if (via !== 'socket') return;
      // Another Mac's session: its own server makes the link (server/memberLink.js); what sets it
      // up is passed on to it, checked here first. Its echoes too, so the one that says all sent
      // by the socket has arrived comes from that Mac.
      if (member) {
        // A Mac on an older version knows none of this: the hub answers for it, as without a link.
        if (!members.direct?.(machine)) {
          if (msg.t === 'echo' && Number.isSafeInteger(msg.n)) sendJson({ t: 'echo', n: msg.n });
          else if (msg.t === 'rtc-offer') sendJson({ t: 'rtc-none' });
          return;
        }
        let clean = null;
        if (msg.t === 'rtc-offer' && typeof msg.sdp === 'string' && msg.sdp.length <= 16384) clean = { t: 'rtc-offer', sdp: msg.sdp, stun: msg.stun === 'both' ? 'both' : 'cloudflare', ...(msg.words === true ? { words: true } : {}) };
        else if (msg.t === 'rtc-candidate' && typeof msg.candidate === 'string' && msg.candidate.length <= 1024 && typeof msg.mid === 'string' && msg.mid.length <= 64) clean = { t: 'rtc-candidate', candidate: msg.candidate, mid: msg.mid };
        else if (msg.t === 'rtc-close') clean = { t: 'rtc-close' };
        else if (msg.t === 'echo' && Number.isSafeInteger(msg.n)) clean = { t: 'echo', n: msg.n };
        if (clean && host && host.writableLength <= 1024 * 1024) host.write(frame(1, Buffer.from(JSON.stringify(clean))));
        return;
      }
      if (msg.t === 'rtc-offer') {
        if (direct || typeof msg.sdp !== 'string' || msg.sdp.length > 16384) return;
        direct = createDirect({
          stun: msg.stun === 'both' ? 'both' : 'cloudflare',
          sendSignal: sendJson,
          onMessage: (buf) => pageMessage(buf, false, 'direct'),
          onOpen: () => { dropping = false; keyFrame(); audit({ source: 'remote', action: 'direct', username: principal.username }); },
          onClose: () => { if (!closed) keyFrame(); },
        });
        if (!direct) return sendJson({ t: 'rtc-none' });
        direct.offer(msg.sdp);
      } else if (msg.t === 'rtc-close') {
        // The page let the link go (it went quiet): the frames come by the socket again at once,
        // not when this side's own checks give up. No second link in this session.
        direct?.close();
      } else if (msg.t === 'rtc-candidate') {
        if (!direct || typeof msg.candidate !== 'string' || msg.candidate.length > 1024 || typeof msg.mid !== 'string' || msg.mid.length > 64) return;
        direct.candidate(msg.candidate, msg.mid);
      }
    }
    function pageMessage(raw, binary, via) {
      if (closed) return;
      if (binary) return close('binary from page');
      if (Date.now() - windowStart > 1000) { windowStart = Date.now(); count = 0; }
      if (++count > 600) return close('too fast');
      // Only clipboard-set is ever large (text is at most 4000 units, 24 KB as JSON): a
      // large message is parsed at most once a second, and one too soon is answered busy.
      const large = raw.length > 32768;
      if (large) {
        const tooSoon = Date.now() - lastLarge < 1000;
        lastLarge = Date.now();
        if (tooSoon) return raw.subarray(0, 24).toString().startsWith('{"t":"clipboard-set"') ? sendJson({ t: 'clipboard-busy' }) : close('too large');
      }
      let msg; try { msg = JSON.parse(raw.toString()); } catch { return close('bad message'); }
      if (!large && msg && typeof msg === 'object' && !Array.isArray(msg) && (msg.t === 'rtc-offer' || msg.t === 'rtc-candidate' || msg.t === 'rtc-close' || msg.t === 'echo')) return signal(msg, via);
      if (!msg || typeof msg !== 'object' || Array.isArray(msg) || typeof msg.t !== 'string' || !Object.hasOwn(MESSAGES, msg.t)) return close('unknown message');
      if (large && msg.t !== 'clipboard-set') return close('too large');
      const clean = fromPage(msg);
      if (!clean) return;
      const clipboard = clean.t.startsWith('clipboard-');
      // The clipboard: at most one use a second; the page is told when it was too soon.
      if (clipboard) {
        if (Date.now() - lastClipboard < 1000) return sendJson(clipboardBusy(clean));
        lastClipboard = Date.now();
      }
      // A password try at most every 3 seconds, each in the log (without it).
      if (clean.t === 'unlock') {
        if (Date.now() - lastUnlock < 3000) return sendJson({ t: 'unlocked', ok: false, busy: true });
        lastUnlock = Date.now();
        audit({ source: 'remote', action: 'unlock', username: principal.username, ...(member ? { member: machine, machine: me.machine } : {}) });
      }
      // The capture core not reading: a page cannot pile up input behind it.
      if (host.writableLength > 1024 * 1024) return close('host backed up');
      host.write(frame(1, Buffer.from(JSON.stringify(clean))));
      // Each use in the log and the Mac's Activity, without its text.
      if (clipboard) audit({ source: 'remote', action: clean.t === 'clipboard-get' ? 'clipboard-read' : 'clipboard-write', username: principal.username, ...(clean.s ? { chars: clean.s.length } : {}), ...(member ? { member: machine, machine: me.machine } : {}) });
      // A force quit loses what was not saved: who did it, and to which app, is kept.
      if (clean.t === 'quit' && clean.force) audit({ source: 'remote', action: 'force-quit', bundle: clean.bundle, username: principal.username, ...(member ? { member: machine, machine: me.machine } : {}) });
    }
    // Still an active admin, still this sign-in, pass not run out.
    timer = setInterval(async () => {
      if (checking || closed) return; checking = true;
      try { const p = await principalOf(token, principal.id); if (!p || p.role !== 'admin') close('signed out'); else if (!passes.check(pass, principal.id, token)) close('pass ended'); }
      catch { close('check failed'); } finally { checking = false; }
    }, tickMs);
  }
  return {
    wss,
    // Who is watching now, for the app's menu (server/localApi.js).
    viewer: () => (current ? { username: current.username, since: current.since, ...(current.machine ? { machine: current.machine } : {}) } : null),
    // The app's "Stop sharing now" and Pause: the viewer is let go, every pass ends,
    // and the sign-in the last viewer watched from is signed out, so the same page
    // cannot simply open the stream again. That holds when the viewer's connection has
    // already closed (the app stops its capture core too). Resolves to whether there
    // was a viewer to end.
    async endViewer(reason = 'ended on the Mac') {
      const target = current ? { userId: current.userId, token: current.token } : last;
      current?.close(reason);
      passes.endAll();
      last = null;
      if (!target) return false;
      await signOut(target.userId, target.token);
      return true;
    },
    close() { current?.close('server stopping'); wss.close(); },
  };
}

module.exports = { installRemoteRoutes, quickTunnelOrigin, clipboardBusy, installRemote, createPasses, readHostToken, hostRunning, connectHost, FROM_PAGE, fromPage, HOME };
