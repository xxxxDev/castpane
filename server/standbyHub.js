// Standing in, the hub's side (docs/multi-mac.md): which members may serve this hub's address
// while it is offline, and what they are given. Asked for on the member, compared and allowed
// on this Mac in the app (never from a page), then kept up to date over the member's link,
// sealed (standbyKeys.js).
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const keys = require('./standbyKeys');
const files = require('./standbyFiles');
const { audit } = require('./services/audit');

const ASK_MS = 10 * 60 * 1000;
// Pairings begun: at most so many by one member, and in all, in an hour.
const ASKS_EACH = 5, ASKS_IN_ALL = 10, ASKS_FOR = 3600000;
const MAX_STANDBYS = 4;

// members: server/members.js. stores: server/stores.js. endSignIn(hash): its open pages told.
function createStandbyHub({ home, data, members, stores, origin, endSignIn = () => {}, checkMs = 5000, slowMs = 60000, whoMs = 20000, fetchFn = fetch, now = () => Date.now(), startedHold = false, name = () => os.hostname().replace(/\.local$/, '') }) {
  const file = path.join(data, 'standby.json');
  let state = load(), timer = null, whoTimer = null, checking = null, problem = '', closed = false;
  // asks: member id -> a pairing under way, in memory only.
  const asks = new Map();
  // sent: member id -> what it was last sent on this link.
  const sent = new Map();
  const waits = new Map();
  // When pairings were begun, by whom: each is one guess at the digits for whoever carries the
  // link, who could otherwise begin them until they match the ones the member shows.
  let begun = [], often = null;
  let hold = startedHold;

  function load() {
    try {
      const s = JSON.parse(files.readPrivate(file));
      if (keys.isHex(s.group) && Array.isArray(s.macs)) {
        return { group: s.group, macs: s.macs.filter((m) => m && /^[0-9a-f]{12}$/.test(m.id) && keys.isHex(m.key) && Number.isSafeInteger(m.out) && Number.isSafeInteger(m.in)).map((m) => ({ id: m.id, key: m.key, out: m.out, in: m.in, since: m.since || null })) };
      }
    } catch { /* none, or not to be trusted */ }
    return { group: '', macs: [] };
  }
  function save() { files.writePrivate(file, JSON.stringify(state)); }
  const mac = (id) => state.macs.find((m) => m.id === id);
  const raw = (id, o) => members.send(id, { t: 'standby', ...o });
  // The number is kept before it is used, so one is never used twice (a restart).
  function say(m, body) { m.out += 1; save(); return raw(m.id, { k: 'box', seq: m.out, box: keys.seal(m.key, 'member', m.id, m.out, body) }); }

  // A standby message from member `id` (members.js, over its link).
  function onMessage(id, m) {
    if (closed) return;
    if (m.k === 'ask') {
      if (!keys.isHex(m.commit)) return;
      if (!asks.has(id) && asks.size >= 8) return;
      begun = begun.filter((b) => now() - b.at < ASKS_FOR);
      if (begun.length >= ASKS_IN_ALL || begun.filter((b) => b.id === id).length >= ASKS_EACH) {
        asks.delete(id); often = { at: now(), text: `${members.name(id)} asked to stand in too often. It can ask again in an hour.` };
        raw(id, { k: 'refused', why: 'often' }); return;
      }
      begun.push({ id, at: now() });
      // A new pairing each time: one shown and not allowed is gone.
      asks.set(id, { commit: m.commit, mine: keys.half(), at: now(), key: '', digits: '', member: false, hub: false });
      const a = asks.get(id);
      raw(id, { k: 'offer', pub: a.mine.pub, nonce: a.mine.nonce });
      return;
    }
    const a = asks.get(id);
    if (m.k === 'reveal') {
      if (!a || a.key || now() - a.at > ASK_MS) return;
      const theirs = { pub: m.pub, nonce: m.nonce };
      if (!keys.isHex(theirs.pub) || !keys.isHex(theirs.nonce) || keys.commitment(theirs) !== a.commit) { asks.delete(id); return; }
      try { const { key, digits } = keys.agree({ mine: a.mine, theirs: theirs.pub, member: theirs, hub: a.mine, memberId: id }); a.key = key; a.digits = digits; } catch { asks.delete(id); }
      return;
    }
    if (m.k === 'cancel') { asks.delete(id); return; }
    // It keeps nothing (turned off there while away): it is one no longer.
    if (m.k === 'none') { drop(id, 'off-there'); return; }
    if (m.k !== 'box' || !Number.isSafeInteger(m.seq) || typeof m.box !== 'string') return;
    // Its word that the person there allowed it, sealed with the key being agreed.
    if (a?.key && !a.member) {
      const body = keys.open(a.key, 'hub', id, m.seq, m.box);
      if (body?.k === 'allowed' && m.seq === 1) { a.member = true; finish(id); return; }
    }
    const s = mac(id);
    if (!s || m.seq <= s.in) return;
    const body = keys.open(s.key, 'hub', id, m.seq, m.box);
    if (!body) return;
    s.in = m.seq; save();
    if (body.k === 'have') { s.have = body.seq; s.haveAt = now(); waits.get(id)?.(body.seq); }
    else if (body.k === 'off') drop(id, 'off-there');
    // It slept, and wants to know what it has is what this Mac has now.
    else if (body.k === 'again') { if (!(now() - sent.get(id)?.at < checkMs)) { sent.delete(id); check(); } }
    else if (body.k === 'ended') endedThere(s, body.sessions);
  }
  // Sign-ins ended while it stood in end here too. Only that: it adds nothing here.
  function endedThere(s, hashes) {
    if (!Array.isArray(hashes)) return;
    const list = hashes.filter(keys.isHex).slice(0, 1000);
    if (!list.length) return;
    stores.sessionsDB.remove({ tokenHash: { $in: list } }, { multi: true }, (e, n) => { if (e) console.error('standby: sign-ins not ended:', e.message); else if (n) audit({ source: 'standby', action: 'sign-ins-ended', member: s.id, count: n }); });
    for (const h of list) endSignIn(h);
  }
  // Allowed on both: it is one from now on, and is sent everything.
  function finish(id) {
    const a = asks.get(id);
    if (!a?.key || !a.member || !a.hub) return;
    asks.delete(id);
    if (!members.has(id)) return;
    if (!state.group) state.group = crypto.randomBytes(32).toString('hex');
    const old = state.macs;
    // Not `out` and `in` from an earlier pairing: the key is new, and the member said its 1.
    state.macs = [...state.macs.filter((m) => m.id !== id), { id, key: a.key, out: 0, in: 1, since: new Date(now()).toISOString() }];
    try { save(); } catch (e) { state.macs = old; problem = `Could not be kept: ${e.message}`; return; }
    audit({ source: 'standby', action: 'allowed', member: id, name: members.name(id) });
    sent.delete(id);
    check();
  }
  function drop(id, why) {
    if (!mac(id)) return false;
    state.macs = state.macs.filter((m) => m.id !== id);
    // What the others prove themselves with changes, so one taken out is no longer believed.
    state.group = state.macs.length ? crypto.randomBytes(32).toString('hex') : '';
    save(); sent.delete(id);
    audit({ source: 'standby', action: why, member: id, name: members.name(id) });
    for (const m of state.macs) sent.delete(m.id);
    check();
    return true;
  }

  // What they keep can no longer be kept up to date: they may not serve it until it can.
  function halt(online) {
    for (const m of online) {
      const link = members.linkOf(m.id), last = sent.get(m.id);
      if (last?.halted && last.link === link) continue;
      if (say(m, { k: 'hold' })) sent.set(m.id, { link, halted: true });
    }
  }
  // Sends each connected stand-in what changed: at once what matters, the rest (when a session
  // was last used) once a minute.
  function check() {
    if (closed) return Promise.resolve();
    if (checking) return checking;
    checking = (async () => {
      for (const m of state.macs.slice()) if (!members.has(m.id)) drop(m.id, 'removed');
      for (const [id, a] of asks) if (now() - a.at > ASK_MS || !members.has(id)) asks.delete(id);
      const online = state.macs.filter((m) => members.online(m.id));
      for (const id of sent.keys()) if (!online.some((m) => m.id === id)) sent.delete(id);
      if (!online.length) return;
      const snap = await files.snapshot({ stores, data, home, origin: origin() });
      problem = !snap ? 'Only an address on your own domain can be taken over.' : snap.size > files.SNAPSHOT_MAX ? 'There is too much to keep on the other Mac.' : '';
      if (problem) return halt(online);
      for (const m of online) {
        const rank = state.macs.indexOf(m), link = members.linkOf(m.id), last = sent.get(m.id);
        const same = last && last.link === link && last.rank === rank && last.hold === hold && !last.halted && last.group === state.group;
        if (same && (last.sum === snap.sum || (last.steady === snap.steady && now() - last.at < slowMs))) continue;
        if (say(m, { k: 'state', state: snap.state, rank, hold, group: state.group, hubName: name() })) sent.set(m.id, { link, rank, hold, group: state.group, sum: snap.sum, steady: snap.steady, at: now(), seq: m.out });
      }
    })().catch((e) => { problem = e.message; console.error('standby:', e.message); try { halt(state.macs.filter((m) => members.online(m.id))); } catch { /* not kept: next time */ } }).finally(() => { checking = null; });
    return checking;
  }

  // Whether the public address answers here or at a Mac standing in (its answer proves it, as
  // this asks with proof): one that stands in is told this Mac is back, and lets it go.
  async function who() {
    if (closed || !state.macs.length || !origin().startsWith('https://')) return null;
    return keys.askWho({ origin: origin(), group: state.group, fetchFn, now });
  }
  timer = setInterval(check, checkMs); timer.unref?.();
  whoTimer = setInterval(who, whoMs); whoTimer.unref?.();

  return {
    onMessage, check, who,
    group: () => state.group,
    // Its link came up: what it has is not known, so it is sent everything again. One that is
    // none (taken out while it was away) is told so, and deletes what it kept; in the clear, as
    // no key is left, and forged it only deletes.
    online(id) { if (mac(id)) { sent.delete(id); check(); } else raw(id, { k: 'none' }); },
    has: (id) => !!mac(id),
    // For the app: who may stand in, how far each is, and the pairings to compare and allow.
    status: () => ({
      problem: problem || (often && now() - often.at < ASKS_FOR ? often.text : ''), hold,
      macs: state.macs.map((m, i) => ({ id: m.id, name: members.name(m.id), rank: i, online: members.online(m.id), since: m.since, haveAt: m.haveAt ? new Date(m.haveAt).toISOString() : null })),
      asks: [...asks].filter(([, a]) => a.key && now() - a.at <= ASK_MS).map(([id, a]) => ({ id, name: members.name(id), digits: a.digits, allowed: a.hub })),
    }),
    // The person at this Mac compared the digits: digits, so what is allowed is what was shown.
    async allow(id, digits) {
      const snap = await files.snapshot({ stores, data, home, origin: origin() });
      if (!snap) throw Object.assign(new Error('Only an address on your own domain can be taken over.'), { status: 409 });
      const a = asks.get(id);
      if (!a?.key || now() - a.at > ASK_MS || a.digits !== digits) throw Object.assign(new Error('That is no longer being asked for'), { status: 409 });
      if (!mac(id) && state.macs.length >= MAX_STANDBYS) throw Object.assign(new Error(`At most ${MAX_STANDBYS} Macs can stand in`), { status: 409 });
      a.hub = true; finish(id);
    },
    refuse(id) { if (asks.delete(id)) raw(id, { k: 'refused' }); },
    // No longer one: told to delete what it has.
    off(id) { const m = mac(id); if (!m) return false; try { say(m, { k: 'off' }); } catch { /* not there */ } return drop(id, 'off'); },
    // The address is being turned off on purpose: the ones connected are told not to take it
    // over, and it waits a moment for their word.
    async standDown(ms = 3000) {
      hold = true;
      const online = state.macs.filter((m) => members.online(m.id));
      const told = await Promise.all(online.map((m) => new Promise((ok) => {
        const t = setTimeout(() => { waits.delete(m.id); ok(''); }, ms);
        let seq = 0;
        waits.set(m.id, (n) => { if (n >= seq) { clearTimeout(t); waits.delete(m.id); ok(m.id); } });
        if (!say(m, { k: 'hold' })) { clearTimeout(t); waits.delete(m.id); ok(''); } else seq = m.out;
      })));
      return { told: told.filter(Boolean).length, missed: state.macs.filter((m) => !told.includes(m.id)).map((m) => members.name(m.id)) };
    },
    close() { closed = true; clearInterval(timer); clearInterval(whoTimer); },
  };
}

// POST /api/standby/who, on the hub and on a server standing in for it: answered only to one
// that proves it holds the group's key, within a minute and once. onPrimary: the hub asked a
// server standing in.
function createWhoRoute({ group, who, onAsked = () => {}, now = () => Date.now() }) {
  const seen = new Map();
  const express = require('express');
  const json = express.json({ limit: '1kb' });
  return (req, res) => json(req, res, (err) => {
    res.setHeader('Cache-Control', 'no-store');
    const no = () => res.status(404).json({ message: 'Not found' });
    const g = group(), b = req.body;
    if (err || !g || !b || typeof b.nonce !== 'string' || !/^[0-9a-f]{32}$/.test(b.nonce) || !Number.isSafeInteger(b.at) || Math.abs(now() - b.at) > 60000 || typeof b.mac !== 'string') return no();
    if (!keys.same(b.mac, keys.mac(g, 'who', b.nonce, b.at))) return no();
    for (const [n, t] of seen) if (now() - t > 120000) seen.delete(n);
    if (seen.has(b.nonce) || seen.size > 5000) return no();
    seen.set(b.nonce, now());
    res.json({ who: who(), mac: keys.mac(g, 'is', b.nonce, who()) });
    onAsked();
  });
}

module.exports = { createStandbyHub, createWhoRoute };
