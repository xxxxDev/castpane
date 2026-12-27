// The Remote page's link (server/remote.js): one socket that brings the capture core's
// H.264 or HEVC frames and answers, and takes the page's requests, clicks and keys. Frames are
// decoded by the browser's own (hardware) decoder and drawn on a canvas; each one shown
// is acknowledged, and the capture core skips frames while three are unshown, so the picture
// stays current instead of falling behind (as Sill does).
import { vetFromMember } from '../../../server/memberWords.mjs';

export function remoteSupported() {
  return typeof window !== 'undefined' && 'VideoDecoder' in window && 'EncodedVideoChunk' in window;
}

// Whether this browser decodes HEVC in hardware: the Mac then sends it, sharper for the
// same bits. Asked once; a browser that cannot say is taken as no.
let hevcAnswer = null;
export function hevcDecodes() {
  if (!hevcAnswer) {
    hevcAnswer = remoteSupported() && typeof VideoDecoder.isConfigSupported === 'function'
      ? VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L153.B0', optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' }).then((r) => !!r.supported, () => false)
      : Promise.resolve(false);
  }
  return hevcAnswer;
}

// machine: another Mac that joined this one (docs/multi-mac.md), or empty for this Mac.
// onCodecFailed: an HEVC stream this browser would not decode after all; ask for H.264.
// onFrame: a frame has been drawn on the canvas.
// direct: 'both', 'cloudflare' or 'off' (js/remotePrefs.js).
// page, was: this connection's name for the server, and the one of this page's it follows when the
// page makes the connection again by itself (server/remote.js: not taken if another page has the
// Mac since).
export function openRemote({ pass, machine = '', canvas, direct: directPref = 'both', page = '', was = '', onMessage = () => {}, onState = () => {}, onStats = () => {}, onLink = () => {}, onCodecFailed = () => {}, onFrame = () => {}, mayAct = () => true }) {
  // The canvas first: without one (the page gone meanwhile) no socket is opened at all.
  if (!canvas) throw new Error('no canvas');
  const ctx = canvas.getContext('2d', { alpha: false, desynchronized: true });
  // No context to draw with: nothing opened either.
  if (!ctx) throw new Error('no drawing context');
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(`${proto}//${location.host}/remote?pass=${encodeURIComponent(pass)}${machine ? `&machine=${encodeURIComponent(machine)}` : ''}${page ? `&page=${encodeURIComponent(page)}` : ''}${was ? `&was=${encodeURIComponent(was)}` : ''}`);
  ws.binaryType = 'arraybuffer';
  let decoder = null, config = null, needKey = true, closed = false, opened = false, shown = false;
  let frames = 0, bytes = 0, statsAt = performance.now();
  // How long each frame takes from the decoder to the canvas, and how many wait: what the
  // page's automatic size reads to tell a device that cannot keep up.
  const sentAt = new Map();let lagSum = 0, lagCount = 0, queueMax = 0;
  // The direct link (server/directLink.js): offered once the Mac has answered; while it is open
  // everything goes and comes that way, and the socket only keeps the session.
  // Input goes the new way only once the server has had all it was sent the old way (an echo by
  // the socket comes back after them): a mouse-up never overtakes its mouse-down.
  let pc = null, dc = null, direct = false, inParts = [], inLength = 0, inputDirect = false, held = null;
  // waitStart: a new picture's started not here yet (newPicture): nothing is drawn till then. A
  // config meanwhile is kept (heldConfig): a Mac from before 2026.11.19 sends its config once,
  // with the picture's first frame, which may come before or after its started; the last one
  // kept is applied at the started (one at a time is started, RemotePage.vue). Where a start was
  // overtaken, that may be the start before's config, until the new one's own comes with its
  // first frame: no frame of it is drawn. whole: a Mac that gives a key frame asked for with its
  // config (2026.11.19 on): it is asked for instead.
  // tail: the direct link has carried something and the echo asked then (n 0, by the socket) is
  // not back: what still comes by the socket meanwhile was sent before the server took the link,
  // so before anything the link brought, however the link fares after (closed, it does not end
  // this: that echo still comes back after all of it). Its frames and configs are not drawn
  // (tailDropped: a key frame, with its config, asked for once it is over).
  // tailStarted: a picture started by the direct link within the tail; a stop or a start's error
  // still coming by the socket then is of a picture before it.
  let waitStart = false, whole = false, heldConfig = null, tail = false, tailDropped = false, tailStarted = false;
  // The tail over: what it let go asked for again (a key frame brings its config).
  function tailOver() {
    tail = false;tailStarted = false;
    if (tailDropped) { tailDropped = false;needKey = true;askKey(true); }
  }
  // Keys and buttons down as far as the Mac has been sent (by either way), so leaving lets go of
  // exactly those: one still held back for the direct link never reached it (finish).
  const downs = new Map();
  const noteDown = (msg) => {
    if (msg.t === 'key' && typeof msg.code === 'string') { if (msg.down) downs.set('k' + msg.code, { t: 'key', code: msg.code, down: false, mods: [] });else downs.delete('k' + msg.code); }
    else if (msg.t === 'button' && Number.isInteger(msg.b)) { if (msg.down) downs.set('b' + msg.b, { t: 'button', b: msg.b, down: false, x: msg.x, y: msg.y });else downs.delete('b' + msg.b); }
  };
  const sendSocket = (msg) => { if (ws.readyState === 1) { ws.send(JSON.stringify(msg));noteDown(msg); } };
  // What a message carries to the Mac's keyboard or pointer, and the key or button it lets go.
  const acts = (m) => m.t === 'text' || m.t === 'scroll' || m.t === 'move' || ((m.t === 'key' || m.t === 'button') && m.down !== false);
  const letsGo = (m) => (m.down !== false ? '' : m.t === 'key' ? 'k' + m.code : m.t === 'button' ? 'b' + m.b : '');
  const pressOf = (m) => (m.down === false ? '' : m.t === 'key' ? 'k' + m.code : m.t === 'button' ? 'b' + m.b : '');
  // Whether it goes. The page says when there is a picture to take what is typed and pointed
  // (mayAct): with none, nothing of it goes (the Mac would give it to whatever it has in front).
  // refused: the keys and buttons whose press did not go; let go, they are not let go there
  // either. taken: those whose press did (or waits for the direct link): let go there whatever
  // became of a repeat of it since.
  const refused = new Set(), taken = new Set();
  const goes = (m) => {
    if (acts(m)) {
      const k = pressOf(m), may = mayAct();
      if (k) { if (may) { taken.add(k);refused.delete(k); } else if (!taken.has(k)) refused.add(k); }
      return may;
    }
    const k = letsGo(m);
    if (k) taken.delete(k);
    return !k || !refused.delete(k);
  };
  const send = (msg, judged = false) => {
    // Held back for the direct link: judged now, as it is typed, and sent in its order when the
    // link is let go (what the page asked since, a stop or another start, comes after it). What
    // cannot be taken now is not held at all: typed with nothing shown, it would else go to the
    // window opened next.
    if (held) { if (goes(msg)) held.push(msg);return; }
    if (!judged && !goes(msg)) return;
    noteDown(msg);
    if (inputDirect && dc?.readyState === 'open') {
      const data = new TextEncoder().encode(JSON.stringify(msg)), CHUNK = 60 * 1024;
      try {
        for (let at = 0; at < data.length || at === 0; at += CHUNK) {
          const end = Math.min(data.length, at + CHUNK), piece = new Uint8Array(1 + end - at);
          piece[0] = (end < data.length ? 1 : 0) | 2;piece.set(data.subarray(at, end), 1);dc.send(piece);
          if (!data.length) break;
        }
        return;
      } catch { /* closing: the socket below */ }
    }
    sendSocket(msg);
  };
  // A key frame asked for: at most once a second while waiting for one; a decoder error or a link
  // gone asks at once (force), and counts as the ask, as does the server's own at a link's opening.
  let keyAskedAt = -Infinity;
  const askKey = (force = false, viaSocket = false) => { const now = performance.now(); if (!force && now - keyAskedAt < 1000) return; keyAskedAt = now; (viaSocket ? sendSocket : send)({ t: 'key-frame' }); };
  // The time a message takes there and back, by whichever way is in use.
  let echoN = 0, echoAt = 0, rtt = 0;
  // Another Mac's messages by the link in the current second.
  let words = 0, wordsAt = 0;
  // A link that went quiet (a phone changing networks) is let go after a few seconds without an
  // answer, and the socket takes over, rather than a frozen picture until the browser notices.
  let echoAnswered = 0;
  const echoTimer = setInterval(() => {
    if (closed) return clearInterval(echoTimer);
    if (inputDirect && echoN > echoAnswered + 2) { try { dc.close(); } catch {} }
    echoAt = performance.now();send({ t: 'echo', n: ++echoN });
  }, 2000);
  function offerDirect() {
    if (typeof RTCPeerConnection === 'undefined' || directPref === 'off') return;
    try {
      const stun = directPref === 'cloudflare' ? ['stun:stun.cloudflare.com:3478'] : ['stun:stun.cloudflare.com:3478', 'stun:stun.l.google.com:19302'];
      pc = new RTCPeerConnection({ iceServers: [{ urls: stun }] });
      dc = pc.createDataChannel('castpane', { ordered: true });
      dc.binaryType = 'arraybuffer';
      dc.onopen = () => { direct = true;needKey = true;keyAskedAt = performance.now();onLink({ rtt, direct }); };
      dc.onclose = () => {
        if (!direct) return;
        direct = false;inputDirect = false;needKey = true;onLink({ rtt, direct });
        // The page has made the connection again (RemotePage.vue): this one sends nothing more.
        if (closed) return;
        if (held) { const q = held;held = null;for (const m of q) sendSocket(m); }
        // The Mac told by the socket, so its frames come that way at once.
        sendSocket({ t: 'rtc-close' });
        askKey(true, true);
        // What was pressed may have been lost with the link: the page lets go of it again.
        onState('direct-lost');
        // Its candidates no longer taken (a member could name any address to be tried).
        try { pc.close(); } catch {}
      };
      dc.onmessage = (e) => {
        if (closed) return;
        const m = new Uint8Array(e.data), flags = m[0];
        // As the server takes them: a piece that says more follows is a whole one, and a message
        // is at most 8 MiB (a frame through the hub is no larger).
        if (((flags & 1) && m.length < 1 + 60 * 1024) || inLength + m.length > 8 * 1024 * 1024) { inParts = [];inLength = 0;try { dc.close(); } catch {} return; }
        inParts.push(m.subarray(1));inLength += m.length - 1;
        if (flags & 1) return;
        let whole = inParts[0];
        if (inParts.length > 1) { whole = new Uint8Array(inLength);let o = 0;for (const p of inParts) { whole.set(p, o);o += p.length; } }
        inParts = [];inLength = 0;
        if (!inputDirect && !held) {
          held = [];tail = true;tailStarted = false;sendSocket({ t: 'echo', n: 0 });
          // Its answer lost (the Mac too busy, or one that never answers): the link is let go (and
          // the page makes the connection again: what the socket brings cannot be told apart).
          setTimeout(() => { if (held && !inputDirect) { try { dc.close(); } catch {} } }, 5000);
        }
        // Another Mac's words by its link are checked here as its hub checks them (the same file,
        // server/memberWords.mjs), each rebuilt from its known fields; the link's own setting-up
        // stays the hub's way.
        if (flags & 2) {
          const s = new TextDecoder().decode(whole);
          if (!machine) text(s);
          else {
            // As many as the hub let a member send (server/members.js): more ends the link.
            const now = performance.now();
            if (now - wordsAt >= 1000) { wordsAt = now;words = 0; }
            if (++words > 1000) { try { dc.close(); } catch {} return; }
            const clean = vetFromMember(s);
            if (clean !== null && !clean.startsWith('{"t":"rtc-')) text(clean);
          }
        }
        else video(whole.byteOffset || whole.byteLength !== whole.buffer.byteLength ? whole.slice().buffer : whole.buffer);
      };
      pc.oniceconnectionstatechange = () => { if (direct && (pc.iceConnectionState === 'disconnected' || pc.iceConnectionState === 'failed')) { try { dc.close(); } catch {} } };
      pc.onicecandidate = (e) => { if (e.candidate?.candidate) sendSocket({ t: 'rtc-candidate', candidate: e.candidate.candidate, mid: e.candidate.sdpMid || '0' }); };
      pc.createOffer().then((o) => pc.setLocalDescription(o)).then(() => sendSocket({ t: 'rtc-offer', sdp: pc.localDescription.sdp, stun: directPref === 'cloudflare' ? 'cloudflare' : 'both', words: true })).catch(() => {});
    } catch { pc = null; }
  }

  function makeDecoder() {
    try { decoder?.close(); } catch {}
    decoder = new VideoDecoder({
      output(frame) {
        const ts = frame.timestamp;
        try {
          if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) { canvas.width = frame.displayWidth; canvas.height = frame.displayHeight; }
          ctx.drawImage(frame, 0, 0);
        } finally { frame.close(); }
        const at = sentAt.get(ts);
        if (at !== undefined) { sentAt.delete(ts);lagSum += performance.now() - at;lagCount++; }
        frames++;shown = true;
        send({ t: 'ack' });
        onFrame();
      },
      error() {
        // HEVC that fails before its first picture: this browser cannot decode it.
        if (hevc() && !shown) { codecFailed();return; }
        needKey = true; askKey(true); if (config) { try { makeDecoder(); } catch {} }
      },
    });
    shown = false;
    needKey = true;
    if (!config) return;
    try { decoder.configure({ codec: config.codec, optimizeForLatency: true, hardwareAcceleration: 'prefer-hardware' }); }
    catch (e) { if (hevc()) codecFailed();else throw e; }
  }
  const hevc = () => !!config?.codec?.startsWith('hvc1');
  function codecFailed() { const was = config;config = null;try { decoder?.close(); } catch {} decoder = null;if (was) onCodecFailed(); }

  ws.onopen = () => { opened = true; onState('open'); };
  ws.onclose = () => { closed = true; try { decoder?.close(); } catch {} try { pc?.close(); } catch {} onState(opened ? 'closed' : 'refused'); };
  ws.onmessage = (e) => {
    // Closed by the page (another connection made): nothing more of it is taken.
    if (closed) return;
    if (typeof e.data === 'string') return text(e.data, true);
    // A frame still coming by the socket once the direct link is open, or from before it (tail):
    // let go (counted shown).
    if (direct || tail) { if (tail) tailDropped = true;send({ t: 'ack' });return; }
    video(e.data);
  };
  let offered = false;
  function text(s, bySocket = false) {
    let msg; try { msg = JSON.parse(s); } catch { return; }
    // Offered once the Mac's first word is here: before, the server is still reaching it (another
    // Mac's through this one takes a while), and an offer then went nowhere.
    if (!offered) { offered = true;offerDirect(); }
    if (msg.t === 'rtc-answer') { pc?.setRemoteDescription({ type: 'answer', sdp: msg.sdp }).catch(() => {});return; }
    if (msg.t === 'rtc-candidate') { pc?.addIceCandidate({ candidate: msg.candidate, sdpMid: msg.mid }).catch(() => {});return; }
    if (msg.t === 'rtc-none') return;
    if (msg.t === 'echo') {
      if (msg.n === 0) {
        if (tail) tailOver();
        if (held) { const q = held;held = null;inputDirect = direct;echoAnswered = echoN;for (const m of q) send(m, true); }
        return;
      }
      if (Number.isSafeInteger(msg.n) && msg.n > echoAnswered) echoAnswered = msg.n;
      if (msg.n === echoN) { rtt = Math.round(performance.now() - echoAt);onLink({ rtt, direct }); }
      return;
    }
    if (msg.t === 'config') {
      // Waiting for a new picture's started, or by the socket after the direct link carried
      // something (sent before it, so before the newest picture): not this picture's, or not its
      // newest. A key frame is asked for, which brings the config again.
      if (waitStart) { heldConfig = msg;return; }
      if (bySocket && tail) { needKey = true;tailDropped = true;return; }
      config = msg; makeDecoder();
    }
    if (tail && !bySocket && msg.t === 'started') tailStarted = true;
    if (bySocket && tailStarted && (msg.t === 'stopped' || (msg.t === 'error' && msg.where === 'start'))) return;
    onMessage(msg, bySocket && tail);
  }
  function video(buffer) {
    const data = new Uint8Array(buffer);
    if (waitStart || !decoder || decoder.state !== 'configured' || data.length < 10) { send({ t: 'ack' }); return; }
    const key = (data[0] & 1) === 1;
    // Waiting for a key frame: one is asked for, not left to the encoder's own interval. By the
    // direct link a key frame can come before the config that goes the hub's way, and then be
    // dropped, the picture stuck until the next one.
    if (needKey && !key) { send({ t: 'ack' }); askKey(); return; }
    needKey = false;
    const view = new DataView(buffer);
    const timestamp = Number(view.getBigUint64(1));
    bytes += data.length;
    if (sentAt.size > 30) sentAt.clear();
    sentAt.set(timestamp, performance.now());
    try { decoder.decode(new EncodedVideoChunk({ type: key ? 'key' : 'delta', timestamp, data: data.subarray(9) }));queueMax = Math.max(queueMax, decoder.decodeQueueSize || 0); }
    catch { needKey = true; send({ t: 'ack' }); askKey(true); }
    const now = performance.now();
    if (now - statsAt >= 1000) {
      onStats({ fps: Math.round(frames * 1000 / (now - statsAt)), mbps: +(bytes * 8 / 1e6 / ((now - statsAt) / 1000)).toFixed(1), lag: lagCount ? Math.round(lagSum / lagCount) : 0, queue: queueMax, width: canvas.width, rtt, direct });
      frames = 0; bytes = 0; statsAt = now; lagSum = 0; lagCount = 0; queueMax = 0;
    }
  }
  return {
    send,
    // The Mac said the window shown closed or is gone: what was typed and pressed at it and is
    // still held back for the direct link is not sent (it would go to whatever is in front
    // there by now), nor is a key or button let go whose press is dropped here.
    dropHeld() {
      if (!held) return;
      held = held.filter((m) => {
        if (acts(m)) { const k = pressOf(m);if (k && !downs.has(k)) { taken.delete(k);refused.add(k); } return false; }
        const k = letsGo(m);
        return !k || !refused.delete(k);
      });
    },
    // Another picture follows (CastpaneOS's window in front changed): frames of the one before,
    // still being decoded, are dropped before they are drawn, and nothing is drawn again until
    // the new one's config and key frame.
    // whole: the Mac gives a key frame asked for with its config (2026.11.19 on): nothing is
    // taken until the page has its started (pictureStarted), and then a key frame is asked for,
    // so a config or frame of the one before, however late, is never drawn as this one.
    // Waiting for a new picture's started (newPicture): nothing drawn meanwhile.
    get waiting() { return waitStart; },
    // Leaving: the keys and buttons the Mac has been sent down let go, then the picture stopped. By
    // the socket while input waits for the direct link (what waits is dropped, not replayed: it
    // never reached the Mac), else as anything goes.
    finish() {
      if (closed) return;
      const out = held ? sendSocket : send;
      for (const m of downs.values()) out(m);
      downs.clear();
      out({ t: 'stop' });
    },
    newPicture(resends = false) { try { decoder?.close(); } catch {} decoder = null;config = null;needKey = true;waitStart = true;whole = resends;heldConfig = null; },
    pictureStarted() {
      if (!waitStart) return;
      waitStart = false;needKey = true;
      // A Mac from before: its picture's config kept, and its first frame is a key frame (one
      // dropped meanwhile is asked for by the next that is not).
      // Told to the page (true) as the config would have been.
      if (!whole) { const kept = heldConfig;heldConfig = null;if (kept) { config = kept;makeDecoder(); } return !!kept; }
      heldConfig = null;askKey(true);
      return false;
    },
    get closed() { return closed; },
    close() { closed = true; clearInterval(echoTimer); try { pc?.close(); } catch {} try { ws.close(); } catch {} try { decoder?.close(); } catch {} },
  };
}

// Where a point on the canvas element falls in the picture, 0…1 each way: the canvas
// is drawn with object-fit: contain, so there may be bars on two sides.
export function pictureRect(canvas) {
  const box = canvas.getBoundingClientRect();
  const vw = canvas.width || 1, vh = canvas.height || 1;
  const scale = Math.min(box.width / vw, box.height / vh);
  const w = vw * scale, h = vh * scale;
  return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
}
export function toPicture(canvas, clientX, clientY) {
  const r = pictureRect(canvas);
  return { x: Math.min(1, Math.max(0, (clientX - r.left) / r.width)), y: Math.min(1, Math.max(0, (clientY - r.top) / r.height)), inside: clientX >= r.left && clientX <= r.left + r.width && clientY >= r.top && clientY <= r.top + r.height };
}

// A typed character, for a shortcut held with the keys row's modifiers (⌘ C).
export function codeOfChar(ch) {
  const c = String(ch || '').toLowerCase();
  if (/^[a-z]$/.test(c)) return 'Key' + c.toUpperCase();
  if (/^[0-9]$/.test(c)) return 'Digit' + c;
  return { ' ': 'Space', '-': 'Minus', '=': 'Equal', '[': 'BracketLeft', ']': 'BracketRight', '\\': 'Backslash', ';': 'Semicolon', "'": 'Quote', ',': 'Comma', '.': 'Period', '/': 'Slash', '`': 'Backquote' }[c] || null;
}

// A Windows or Linux keyboard's habits, as the Mac's own keys: Ctrl is otherwise simply ⌘, and
// Ctrl+← would go to the line's start, not a word back.
export function otherKeyboardKey({ code, ctrl, alt, shift, win }) {
  if (win) return null;
  const s = shift ? ['shift'] : [], arrow = /^Arrow(Left|Right)$/.test(code);
  if (!ctrl && !alt && code === 'Home') return { code: 'ArrowLeft', mods: [...s, 'meta'] };
  if (!ctrl && !alt && code === 'End') return { code: 'ArrowRight', mods: [...s, 'meta'] };
  if (alt && !ctrl && code === 'F4') return { code: 'KeyQ', mods: ['meta'] };
  if (alt && !ctrl && code === 'Tab') return { code: 'Tab', mods: [...s, 'meta'] };
  if (!ctrl || alt) return null;
  if (code === 'Home') return { code: 'ArrowUp', mods: [...s, 'meta'] };
  if (code === 'End') return { code: 'ArrowDown', mods: [...s, 'meta'] };
  if (arrow) return { code, mods: [...s, 'alt'] };
  if (code === 'Backspace' || code === 'Delete') return { code, mods: ['alt'] };
  if (code === 'KeyY' && !shift) return { code: 'KeyZ', mods: ['shift', 'meta'] };
  if (code === 'Tab') return { code: 'Tab', mods: [...s, 'ctrl'] };
  if (code === 'F4') return { code: 'KeyW', mods: ['meta'] };
  return null;
}

// For a 1920 × 1080 picture: the Mac gives a larger one more (Session.scaledBitrate).
export const QUALITY = { low: 2_000_000, standard: 6_000_000, high: 12_000_000, max: 25_000_000 };
export const RESOLUTION = { '1280': 1280, '1920': 1920, '2560': 2560, native: 3840 };
export const STEPS = ['1280', '1920', '2560', 'native'], QSTEPS = ['low', 'standard', 'high'];

// One second's figures (fps, lag: ms from the decoder to the canvas, queue: frames waiting)
// for the automatic size and quality. Three seconds behind: a step down, size first, never
// below 1280 and low. Long enough without: a step up, quality back first, never past the
// device's top or where it started. Each step down doubles the wait before the next step
// up, so it does not swing back and forth. Returns 'down', 'up' or null; auto is changed.
// res, q: whether each is left to automatic.
export function autoStep(auto, s, { res, q, top, start }) {
  if (!res && !q) return null;
  if (auto.cool > 0) { auto.cool--;return null; }
  const behind = s.fps > 0 && (s.queue >= 3 || s.lag > Math.max(50, 1500 / Math.max(s.fps, 1)));
  if (behind) { auto.bad++;auto.good = 0; } else if (s.fps > 0) { auto.bad = 0;auto.good++; }
  const r = STEPS.indexOf(auto.res), k = QSTEPS.indexOf(auto.q);
  if (auto.bad >= 3) {
    auto.bad = 0;
    if (res && r > 0) auto.res = STEPS[r - 1];
    else if (q && k > 0) auto.q = QSTEPS[k - 1];
    else return null;
    auto.good = 0;auto.upAfter = Math.min(auto.upAfter * 2, 240);auto.cool = 5;
    return 'down';
  }
  if (auto.good >= auto.upAfter) {
    auto.good = 0;
    if (q && k < QSTEPS.indexOf(start.q)) auto.q = QSTEPS[k + 1];
    else if (res && r < STEPS.indexOf(top) && r < STEPS.indexOf(start.res)) auto.res = STEPS[r + 1];
    else return null;
    auto.cool = 5;
    return 'up';
  }
  return null;
}
