// Standing in, the member's side (docs/multi-mac.md): this Mac keeps what the hub gives it
// (standbyFiles.js) and, when the hub's address is down, serves it: a second server on this Mac
// with the hub's accounts, its own port and its own folder, reached by the hub's own tunnel,
// which the app runs. It ends as soon as the hub is back.
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const keys = require('./standbyKeys');
const files = require('./standbyFiles');
const { cleanName } = require('./members');
const { audit } = require('./services/audit');

const ASK_MS = 10 * 60 * 1000;
const quote = (s) => JSON.stringify(String(s));

// What the public address says: 'gone' when nothing at all serves it (Cloudflare's 1033: its
// tunnel has no connection, which also says this Mac itself is on the internet), 'there', or
// 'unknown' (anything else, this Mac offline included).
async function probeAddress(origin, fetchFn = fetch) {
  try {
    const r = await fetchFn(`${origin}/api/health`, { redirect: 'manual', signal: AbortSignal.timeout(8000), headers: { 'cache-control': 'no-cache' } });
    if (r.status === 530) return /\b1033\b/.test((await r.text()).slice(0, 65536)) ? 'gone' : 'unknown';
    return r.status === 200 ? 'there' : 'unknown';
  } catch { return 'unknown'; }
}

// The second server (server/start.js) on this Mac, with the hub's data in `data`.
function startServer({ home, data, port, origin, env = process.env, onAsked, onExit }) {
  // This Mac's own secrets stay its own: that server reads its folder's.
  const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !/^(JWT_SECRET|VAPID_|PUSH_SUBSCRIPTION_)/.test(k)));
  const child = spawn(process.execPath, [path.join(__dirname, 'start.js')], {
    cwd: __dirname, stdio: ['pipe', 'inherit', 'inherit', 'ipc'],
    env: { ...clean, CASTPANE_HOME: home, CASTPANE_DATA: data, CASTPANE_PORT: String(port), CASTPANE_PUBLIC_ORIGIN: origin, CASTPANE_STANDBY: '1', CASTPANE_CONNECTION: 'domain', CASTPANE_EXIT_ON_STDIN_EOF: '1', DB_DIR: '', CASTPANE_AUDIT_LOG: path.join(home, 'data', 'audit', 'standby-audit.log'), CASTPANE_SECURITY_DIR: '' },
  });
  let over = false;
  const done = () => { if (over) return; over = true; onExit(); };
  child.on('error', done); child.on('exit', done);
  child.stdin.on('error', () => {});
  child.on('message', (m) => { if (m?.t === 'asked') onAsked(); });
  return {
    // Ended by its stdin, as the app ends the server; killed if it does not.
    stop: () => new Promise((ok) => {
      if (over) return ok();
      const kill = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } }, 5000);
      child.once('exit', () => { clearTimeout(kill); ok(); });
      try { child.stdin.end(); child.kill('SIGTERM'); } catch { /* gone */ }
    }),
  };
}

// running(): this Mac is sharing. link: server/memberLink.js (state, memberId, say).
function createStandbyMember({ home, port, running, local = null, probe = probeAddress, askWho = keys.askWho, start = startServer, tickMs = 10000, downMs = 45000, rankMs = 60000, recheckMs = 10 * 60000, askedMs = 60000, pauseMs = 60000, sleptMs = 90000, now = () => Date.now(), name = () => '' }) {
  const dir = path.join(home, 'standby'), file = path.join(dir, 'state.json'), runDir = path.join(dir, 'run');
  let kept = load(), ask = null, link = null, timer = null, closed = false, busy = false;
  // active: null, or what is being served: {server, state, since, checkAt}.
  let active = null, lostAt = now(), gone = 0, tunnelOn = false, pausing = null, pending = kept?.ended || null, viewer = null, problem = '';
  // fresh: the hub sent what is kept, or said it is the same, since this process started and since
  // this Mac last slept. Without it, what was ended on the hub meanwhile would work here again.
  let fresh = false, lastTick = now();
  // Sign-ins ended while it served, though it stopped with a crash.
  if (kept?.state && fs.existsSync(runDir)) try { noteEnded(kept.state); } catch { /* not readable */ }
  clean();

  function load() {
    try {
      const s = JSON.parse(files.readPrivate(file));
      if (!keys.isHex(s.key) || typeof s.hub !== 'string' || !/^[0-9a-f]{12}$/.test(s.id) || !Number.isSafeInteger(s.in) || !Number.isSafeInteger(s.out)) return null;
      const state = s.state ? files.checkState(s.state) : null;
      return { hub: s.hub, id: s.id, key: s.key, in: s.in, out: s.out, state, rank: Number.isInteger(s.rank) ? s.rank : 0, group: keys.isHex(s.group) ? s.group : '', hold: s.hold === true, hubName: cleanName(s.hubName), at: s.at || null, ended: Array.isArray(s.ended) ? s.ended.filter(keys.isHex) : null };
    } catch { return null; }
  }
  function save() { files.privateDir(dir); files.writePrivate(file, JSON.stringify(kept)); }
  // What a server standing in left (a crash): nothing of it is kept.
  function clean() { for (const f of [runDir, path.join(dir, 'config.yml'), path.join(dir, 'tunnel.json')]) fs.rmSync(f, { recursive: true, force: true }); }
  function noteEnded(state) {
    const ended = files.endedSessions(runDir, state, now());
    if (ended.length) { pending = [...new Set([...(pending || []), ...ended])]; kept.ended = pending; try { save(); } catch { /* said when it can be */ } }
  }
  function forget(why) {
    const had = !!kept;
    kept = null; pending = null; ask = null; fresh = false;
    const done = stopServing(why);
    fs.rmSync(file, { force: true });
    if (had) audit({ source: 'standby', action: 'off', reason: why });
    return done;
  }
  const raw = (o) => !!link?.say({ t: 'standby', ...o });
  function say(body) { kept.out += 1; save(); return raw({ k: 'box', seq: kept.out, box: keys.seal(kept.key, 'hub', kept.id, kept.out, body) }); }

  // A standby message from the hub (memberLink.js).
  function onMessage(m) {
    if (closed || !link) return;
    if (m.k === 'offer') {
      if (!ask || ask.key || !keys.isHex(m.pub) || !keys.isHex(m.nonce)) return;
      try {
        const { key, digits } = keys.agree({ mine: ask.mine, theirs: m.pub, member: ask.mine, hub: { pub: m.pub, nonce: m.nonce }, memberId: ask.id });
        ask.key = key; ask.digits = digits;
      } catch { ask = null; return; }
      raw({ k: 'reveal', pub: ask.mine.pub, nonce: ask.mine.nonce });
      return;
    }
    if (m.k === 'refused') { if (ask) { ask = null; problem = m.why === 'often' ? 'It was asked too often. Try again in an hour.' : 'The other Mac did not allow it.'; } return; }
    // The hub knows it as none (taken out while this Mac was away): nothing is kept for it.
    if (m.k === 'none') { if (kept) forget('off-there'); return; }
    if (m.k !== 'box' || !Number.isSafeInteger(m.seq) || typeof m.box !== 'string') return;
    // The first thing sealed with the new key: the hub allowed it too.
    if (ask?.allowed && ask.key) {
      const body = keys.open(ask.key, 'member', ask.id, m.seq, m.box);
      if (body) {
        kept = { hub: ask.hub, id: ask.id, key: ask.key, in: 0, out: 1, state: null, rank: 0, group: '', hold: false, hubName: '', at: null, ended: null };
        ask = null; pending = null;
        audit({ source: 'standby', action: 'on', hub: kept.hub });
        return boxed(m.seq, body);
      }
    }
    // Turned off here while the hub was away: it is told.
    if (!kept) { if (!ask) raw({ k: 'none' }); return; }
    if (m.seq <= kept.in) return;
    const body = keys.open(kept.key, 'member', kept.id, m.seq, m.box);
    if (body) boxed(m.seq, body);
  }
  function boxed(seq, body) {
    if (seq <= kept.in) return;
    if (body.k === 'off') { forget('off-there'); return; }
    if (body.k === 'state') {
      const state = files.checkState(body.state);
      if (!state || state.origin !== kept.hub || !keys.isHex(body.group)) return;
      kept.in = seq; kept.state = state; kept.group = body.group; kept.hold = body.hold === true;
      kept.rank = Number.isInteger(body.rank) && body.rank >= 0 && body.rank < 32 ? body.rank : 0;
      kept.hubName = cleanName(body.hubName);
      kept.at = new Date(now()).toISOString(); problem = ''; fresh = true;
    } else if (body.k === 'hold') { kept.in = seq; kept.hold = true; }
    else return;
    try { save(); say({ k: 'have', seq }); } catch (e) { problem = `Could not be kept: ${e.message}`; }
    sendEnded();
  }
  // Sign-ins ended while this Mac stood in, told to the hub until it was said on a live link.
  function sendEnded() {
    if (!kept || !pending?.length || active) return;
    if (say({ k: 'ended', sessions: pending.slice(0, 1000) })) { pending = null; kept.ended = null; save(); }
  }

  async function serve() {
    const state = kept.state, hub = kept.hub;
    files.writeData(runDir, state);
    // Who it stands in for, and as which member (server/start.js reads it).
    files.writePrivate(path.join(runDir, 'standby-run.json'), JSON.stringify({ self: kept.id, group: kept.group, rank: kept.rank, hubName: kept.hubName, name: name() }));
    files.writePrivate(path.join(dir, 'tunnel.json'), state.tunnel.credentials);
    files.writePrivate(path.join(dir, 'config.yml'), `# Written by Castpane while it stands in for ${new URL(hub).hostname}; removed after.\ntunnel: ${quote(state.tunnel.id)}\ncredentials-file: ${quote(path.join(dir, 'tunnel.json'))}\nno-autoupdate: true\ningress:\n  - hostname: ${quote(new URL(hub).hostname)}\n    service: ${quote(`http://127.0.0.1:${port}`)}\n  - service: http_status:404\n`);
    const mine = { state, since: new Date(now()).toISOString(), checkAt: now() + recheckMs, askedAt: 0, askedWait: askedMs, server: null };
    active = mine;
    mine.server = start({ home, data: runDir, port, origin: hub, 
      // The hub is there again, though maybe not its tunnel: looked at, less and less often while
      // it is not.
      onAsked: () => {
        if (active !== mine || pausing || now() < mine.askedAt) return;
        pausing = { at: now() };
        mine.askedAt = now() + mine.askedWait; mine.askedWait = Math.min(mine.askedWait * 2, recheckMs);
      },
      onExit: () => { if (active === mine) stopServing('the server stopped'); } });
    audit({ source: 'standby', action: 'started', hub });
  }
  function stopServing(why) {
    if (!active) { clean(); return Promise.resolve(); }
    const was = active; active = null; pausing = null; gone = 0; lostAt = now(); viewer = null;
    audit({ source: 'standby', action: 'ended', reason: why, seconds: Math.round((now() - Date.parse(was.since)) / 1000) });
    return Promise.resolve(was.server?.stop()).then(() => {
      if (kept) noteEnded(was.state);
      if (!active) clean();
      sendEnded();
    });
  }

  const ready = () => kept?.state && fresh && !kept.hold && kept.group && running() && link;
  async function tick() {
    if (closed || busy) return;
    busy = true;
    try {
      // This Mac slept (or this process hung): the hub may have been there meanwhile.
      const slept = now() - lastTick > sleptMs; lastTick = now();
      if (slept) { fresh = false; gone = 0; if (active) await stopServing('this Mac slept'); }
      if (kept?.state && !fresh && !kept.hold && link?.primary() && !active) say({ k: 'again' });
      // Nothing to send on an ask nobody answered.
      if (ask && now() - ask.at > ASK_MS) ask = null;
      if (active) {
        if (!ready()) return void await stopServing('sharing stopped');
        if (local) viewer = await local.viewer(port).catch(() => viewer);
        // Two tunnels to one address: the edge may take all of one place to this Mac, where the
        // hub cannot be seen. With nobody viewing, it lets go for a moment and looks.
        if (!pausing && now() >= active.checkAt && !viewer) { pausing = { at: now() }; }
        if (pausing && !tunnelOn) {
          const p = await probe(kept.hub);
          if (!active) return;
          const who = p === 'there' ? await askWho({ origin: kept.hub, group: kept.group }) : null;
          if (!active || !pausing) return;
          const over = now() - pausing.at > pauseMs;
          // Its own tunnel may still answer for a moment; not for as long as this.
          if (who === 'hub' || (p === 'there' && over)) return void await stopServing('the hub is back');
          if (p === 'gone' || over) { pausing = null; active.checkAt = now() + recheckMs; }
        } else if (pausing && now() - pausing.at > pauseMs) { pausing = null; active.checkAt = now() + recheckMs; }
        return;
      }
      if (!ready() || link.primary()) { gone = 0; lostAt = now(); return; }
      if (now() - lostAt < downMs + kept.rank * rankMs) return;
      const p = await probe(kept.hub);
      if (closed || active || !ready() || link.primary()) { gone = 0; return; }
      gone = p === 'gone' ? gone + 1 : 0;
      if (gone >= 3) await serve();
    } catch (e) { problem = e.message; console.error('standby:', e.message); } finally { busy = false; }
  }
  timer = setInterval(tick, tickMs); timer.unref?.();

  return {
    onMessage, tick, forget,
    // The link this Mac has to the hub (memberLink.js): say(o), primary() (it is up, with the
    // hub itself), id(), hub().
    attach(l) { link = l; if (kept && (kept.hub !== l.hub() || kept.id !== l.id())) forget('another hub'); },
    // The link came up. With the hub itself: this Mac lets its address go. With another Mac
    // standing in for it that comes before this one: the same.
    linked({ standby, rank }) {
      if (!active) { if (!standby) { gone = 0; lostAt = now(); sendEnded(); } return; }
      if (!standby) stopServing('the hub is back');
      else if (Number.isInteger(rank) && rank < kept.rank) stopServing('another Mac stands in');
    },
    serving: () => !!active,
    port,
    status: () => ({ on: !!kept, ready: !!kept?.state, hold: !!kept?.hold, at: kept?.at || null, active: !!active, since: active?.since || null, tunnel: !!active && !pausing, problem,
      ask: ask ? { digits: ask.digits || null, allowed: ask.allowed } : null, viewer }),
    // The person at this Mac turns it on: the digits then show on both Macs.
    ask() {
      if (!link?.primary()) throw Object.assign(new Error('This Mac is not connected to that Mac now'), { status: 409 });
      const mine = keys.half();
      ask = { mine, id: link.id(), hub: link.hub(), at: now(), key: '', digits: '', allowed: false }; problem = '';
      if (!raw({ k: 'ask', commit: keys.commitment(mine) })) { ask = null; throw Object.assign(new Error('The other Mac did not answer'), { status: 502 }); }
    },
    allow(digits) {
      if (!ask?.key || ask.digits !== digits) throw Object.assign(new Error('That is no longer being asked for'), { status: 409 });
      ask.allowed = true;
      raw({ k: 'box', seq: 1, box: keys.seal(ask.key, 'hub', ask.id, 1, { k: 'allowed' }) });
    },
    cancel() { if (ask) { ask = null; raw({ k: 'cancel' }); } },
    off() { if (kept) try { say({ k: 'off' }); } catch { /* not there */ } return forget('off'); },
    // The app: whether the tunnel runs now; answered whether it should.
    tunnel(on) { tunnelOn = on === true; if (pausing && !tunnelOn) tick(); return !!active && !pausing; },
    viewer: () => (active ? viewer : null),
    endViewer: () => (active && local ? local.endViewer(port) : Promise.resolve(false)),
    async close() { closed = true; clearInterval(timer); await stopServing('closing'); },
  };
}

module.exports = { createStandbyMember, probeAddress, startServer };
