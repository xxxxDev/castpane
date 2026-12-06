// A stand-in Mac's keys (docs/multi-mac.md, "Standing in"): the hub and the member agree on a
// key neither the tunnel between them nor anyone on it knows, and say everything else sealed
// with it. The link itself ends at Cloudflare, and what is said here (the accounts, the
// sign-in secret, the tunnel's credentials) is for the two Macs alone.
//
// The member commits to its half first and shows it only after the hub's has come, so a
// machine in the middle has one blind try at a pair of halves whose six digits agree; the
// person compares the digits on the two Macs and allows it on each, in the app.
const crypto = require('node:crypto');

const HEX64 = /^[0-9a-f]{64}$/;
const isHex = (v) => typeof v === 'string' && HEX64.test(v);
const sha = (...parts) => { const h = crypto.createHash('sha256'); for (const p of parts) { const b = Buffer.from(String(p)); const n = Buffer.alloc(4); n.writeUInt32BE(b.length); h.update(n).update(b); } return h.digest(); };
const SPKI = Buffer.from('302a300506032b656e032100', 'hex');
const publicOf = (hex) => crypto.createPublicKey({ key: Buffer.concat([SPKI, Buffer.from(hex, 'hex')]), format: 'der', type: 'spki' });

// One side's half: a new X25519 key pair and a nonce.
function half() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return { privateKey, pub: publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex'), nonce: crypto.randomBytes(32).toString('hex') };
}
const commitment = (h) => sha('castpane standby commit', h.pub, h.nonce).toString('hex');
// What both sides get from the two halves: the key, and the six digits to compare. memberId is
// in it, so a pairing of one member is not one of another.
function agree({ mine, theirs, member, hub, memberId }) {
  const shared = crypto.diffieHellman({ privateKey: mine.privateKey, publicKey: publicOf(theirs) });
  if (shared.every((b) => b === 0)) throw new Error('bad key');
  const transcript = sha('castpane standby', memberId, member.pub, member.nonce, hub.pub, hub.nonce);
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, transcript, 'castpane standby key', 32)).toString('hex');
  const digits = String(sha('castpane standby digits', transcript.toString('hex'), key).readUInt32BE(0) % 1000000).padStart(6, '0');
  return { key, digits };
}

// A message sealed for the other side: to ('hub' or 'member'), whose link, and a number that
// only grows, so one said before is not said again.
function seal(key, to, memberId, seq, body) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'hex'), iv);
  c.setAAD(sha('castpane standby message', to, memberId, seq));
  const data = Buffer.concat([c.update(JSON.stringify(body), 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), data]).toString('base64');
}
function open(key, to, memberId, seq, box) {
  try {
    const raw = Buffer.from(box, 'base64');
    if (raw.length < 29) return null;
    const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(key, 'hex'), raw.subarray(0, 12));
    d.setAAD(sha('castpane standby message', to, memberId, seq));
    d.setAuthTag(raw.subarray(12, 28));
    const body = JSON.parse(Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch { return null; }
}
const mac = (key, ...parts) => crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(sha(...parts)).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// Who answers at the address, the hub or a Mac standing in for it: asked with proof of the
// group's key, and believed only with proof of it. Null: no such answer.
async function askWho({ origin, group, fetchFn = fetch, now = Date.now }) {
  const nonce = crypto.randomBytes(16).toString('hex'), at = now();
  try {
    const r = await fetchFn(`${origin}/api/standby/who`, { method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(8000), body: JSON.stringify({ nonce, at, mac: mac(group, 'who', nonce, at) }) });
    if (r.status !== 200) return null;
    const a = await r.json();
    return same(a?.mac, mac(group, 'is', nonce, a?.who)) ? a.who : null;
  } catch { return null; }
}

module.exports = { askWho, half, commitment, agree, seal, open, mac, same, isHex };
