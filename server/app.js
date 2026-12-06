// The web service: sign-in, accounts, devices, notifications, the remote relay's
// routes and the PWA itself. server/start.js sets the environment up and starts it.
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const compression = require('compression');
const authRoutes = require('./routes/authRoutes');
const pushRoutes = require('./routes/pushRoutes');
const { security } = require('./services/securityLog');
const { resolveClientIp } = require('./services/clientIp');
const { audit, auditRefused } = require('./services/audit');
const { verifyToken } = require('./middlewares/authMiddleware');
const {
  isAllowedOrigin,
  issueCsrfCookie,
  requireAllowedOrigin,
  requireJsonContentType,
  requireCsrfToken,
  rateLimit,
  jsonBodyErrorHandler,
  JSON_BODY_LIMIT,
} = require('./middlewares/requestGuards');

const { PRODUCT, isAllowedHost, isHttpsHost, publicOrigin } = require('./siteConfig');
// A wrong setting stops the service at start, not at the first request.
publicOrigin();
// CASTPANE_WEB_DIST: the built PWA. Castpane.app passes Contents/Resources/web; a
// checkout serves web/dist; a throwaway test instance a scratch build.
const DIST_DIR = process.env[PRODUCT.env.distDir] || path.join(__dirname, '..', 'web', 'dist');

// Content-Security-Policy: scripts come only from this origin, plus the inline scripts
// of the pages in the build (index.html's theme bootstrap, reset-sw.html's recovery
// script), each allowed by its hash. The hashes are taken from the files actually
// being served and re-taken whenever a rebuild changes them, so a rebuild cannot
// quietly break a page or widen the policy. Styles stay 'unsafe-inline': Framework7
// writes style attributes.
let inlineScripts = { stamp: '', sources: '' };
function inlineScriptSources() {
  try {
    const pages = fs.readdirSync(DIST_DIR).filter((name) => name.endsWith('.html')).sort().map((name) => path.join(DIST_DIR, name));
    const stamp = pages.map((file) => `${file}:${fs.statSync(file).mtimeMs}`).join('|');
    if (stamp !== inlineScripts.stamp) {
      const bodies = pages.flatMap((file) => [...fs.readFileSync(file, 'utf8').matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]));
      const hashes = new Set(bodies.map((body) => `'sha256-${crypto.createHash('sha256').update(body).digest('base64')}'`));
      inlineScripts = { stamp, sources: [...hashes].join(' ') };
    }
  } catch {
    inlineScripts = { stamp: '', sources: '' };
  }
  return inlineScripts.sources;
}
function contentSecurityPolicy(host) {
  return [
    "default-src 'self'",
    `script-src 'self' ${inlineScriptSources()}`.trim(),
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    `connect-src 'self' ws://${host} wss://${host}`,
    "worker-src 'self'",
    "manifest-src 'self'",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    // Nothing frames this app, itself included: a framed Remote page could be
    // clicked through by the page around it.
    "frame-ancestors 'none'",
  ].map((line) => [line, ...(PRODUCT.cspExtraSources[line.split(' ')[0]] || [])].join(' ')).join('; ');
}

// standIn: this server stands in for another Mac's while that is away (docs/multi-mac.md).
// Sign-in and Remote work; what would change the account is the hub's own to keep.
const STAND_IN_ALLOWED = [
  ['POST', /^\/auth\/(login(\/code|\/start)?|logout|passkey\/(start|finish)|qr\/start|qr\/[A-Za-z0-9_-]+\/decide)$/],
  // The page says its notifications again at each start: kept for as long as this one serves.
  ['PUT', /^\/push\/subscription$/],
  ['DELETE', /^\/auth\/sessions\/[^/]+$/],
  ['POST', /^\/remote\/pass(\/passkey|\/check|\/end)?$/],
];
function refuseInStandIn(req, res, next) {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS' || STAND_IN_ALLOWED.some(([m, p]) => m === req.method && p.test(req.path))) return next();
  res.status(423).json({ message: 'Another Mac stands in for this one: this can be changed once it is back', code: 'STANDING_IN' });
}

function createApp({ remoteRoutes = null, localRoutes = null, standbyRoute = null, standIn = false } = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    if (!isAllowedHost(req.headers.host)) return res.status(403).json({ message: 'Invalid Host' });
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', contentSecurityPolicy(req.headers.host));
    // Only the public HTTPS host is pinned to HTTPS (its tunnel or proxy serves it over
    // TLS); loopback stays plain HTTP.
    if (isHttpsHost(req.headers.host)) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Responses are compressed (the tunnel carries less); WebSocket upgrades are not responses.
  app.use(compression());

  // The app's own channel (server/localApi.js): 127.0.0.1 and its bearer token only,
  // before anything that expects a browser (Origin, CSRF, cookies). Never audited with
  // the token, never counted as a refused browser request.
  if (localRoutes) app.use('/api/local', localRoutes);

  // A Mac that may stand in for this one, and this one, proving which answers the address
  // (server/standbyHub.js): no browser, no session; nothing without the key both hold.
  if (standbyRoute) app.post('/api/standby/who', rateLimit({ windowMs: 60 * 1000, max: 60 }), standbyRoute);

  // Requests the site's guards turned away, counted a day for the admin's security
  // page (services/securityLog.js): not signed in, rate-limited, refused.
  app.use('/api', (req, res, next) => {
    res.on('finish', () => { const s = res.statusCode; if (s === 401) security.guard('unauth'); else if (s === 429) security.guard('rate'); else if (s === 403) security.guard('refused'); });
    next();
  });
  // Refuse cross-site mutations explicitly, and before cors(). cors() does not refuse a
  // request (an origin not allowed is only given no CORS headers, so the browser keeps
  // the answer from that page), and it deliberately waves through a request carrying
  // no Origin at all, which is the actual hole. Safe methods are not gated.
  app.use('/api', requireAllowedOrigin);
  app.use(cors({
    credentials: true,
    origin(origin, callback) {
      // false: no CORS headers, and no error (an error was a 500 and a logged stack
      // trace for every preflight from another site).
      callback(null, !origin || isAllowedOrigin(origin));
    },
  }));

  app.use(express.json({ limit: JSON_BODY_LIMIT }));
  app.use(jsonBodyErrorHandler);
  app.use(cookieParser());
  // cookie-parser turns a cookie written as j:{…} into an object. A session cookie is a
  // string or it is nothing: dropped here, before any route can hand it to a query.
  app.use((req, res, next) => { for (const k of ['session_id']) if (k in req.cookies && typeof req.cookies[k] !== 'string') delete req.cookies[k]; next(); });
  app.use('/api', (req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
  app.use('/api', (req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      // A request from someone not signed in is budgeted: anyone can send those.
      (!req.username ? auditRefused : audit)({
        method: req.method,
        path: req.originalUrl,
        status: res.statusCode,
        ms: Date.now() - started,
        // A name typed by someone not signed in, on a request that failed, may be a
        // password put in the wrong box: only its first letters are kept, as in the
        // security log.
        username: req.username || (typeof req.body?.username === 'string' ? (res.statusCode < 400 || req.body.username.length <= 3 ? req.body.username.slice(0, 80) : `${req.body.username.slice(0, 3)}…`) : undefined),
        role: req.role,
        hasSessionCookie: Boolean(req.cookies?.session_id),
        ip: resolveClientIp(req),
      });
    });
    next();
  });
  app.use((req, res, next) => { res.setHeader('X-Robots-Tag', 'noindex, nofollow'); next(); });

  // The rest of the site-wide mutation policy, mounted on /api itself so every
  // mutation inherits it without opting in. GET/HEAD pass straight through.
  app.use('/api', rateLimit({ windowMs: 5 * 60 * 1000, max: 60 }), issueCsrfCookie, requireJsonContentType, requireCsrfToken({ exempt: ['/auth/login'] }));
  // Login holds no session, and so no CSRF token, yet: it is CSRF-exempt above and
  // instead carries a stricter volume cap of its own. That is a different control
  // from authController's failure-based lockout, which only counts failures: this one
  // caps attempts whether they succeed or not. Each step has its own count.
  app.post('/api/auth/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }));
  app.post('/api/auth/login/code', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }));
  app.post('/api/auth/login/start', rateLimit({ windowMs: 15 * 60 * 1000, max: 60 }));
  // A login page asks for a QR request each minute, holding no session: a cap of its own.
  app.use('/api/auth/qr/start', rateLimit({ windowMs: 15 * 60 * 1000, max: 40 }));
  // Passkey sign-in, before a session: each try is a challenge and a signature check.
  app.use('/api/auth/passkey', rateLimit({ windowMs: 15 * 60 * 1000, max: 80 }));
  // A remote pass is a password (and code) check: capped like a sign-in.
  app.use('/api/remote/pass', rateLimit({ windowMs: 15 * 60 * 1000, max: 30 }));

  if (standIn) app.use('/api', refuseInStandIn);
  app.get('/api/health', (req, res) => res.json({ ok: true, service: 'castpane' }));
  app.use('/api/auth', authRoutes);
  app.use('/api/push', pushRoutes);
  app.use('/api/admin/security', require('./routes/adminSecurityRoutes'));
  if (remoteRoutes) remoteRoutes(app, { verifyToken });
  app.use('/api', (req, res) => res.status(404).json({ message: 'Not found' }));

  // Unhashed PWA control files must revalidate on every load: when the origin is
  // silent a CDN may inject a months-long browser TTL, and a cached stale
  // registerSW.js once stranded browsers in a worker-less state. Hashed /assets/ names
  // change every build, so they may cache forever, but only if we say so explicitly.
  const NO_CACHE_BASENAMES = new Set([
    'index.html',
    'registerSW.js',
    'sw.js',
    'push-handler.js',
    'push-config.js',
    'manifest.webmanifest',
    // The update check reads this to learn which build the origin is serving. A cached
    // copy makes the app compare itself against its own stale answer, so the check
    // silently never fires (the other half of the precache exclusion in
    // web/vite.config.js).
    'version.json',
  ]);
  function staticCacheHeaders(res, filePath) {
    if (NO_CACHE_BASENAMES.has(path.basename(filePath))) res.setHeader('Cache-Control', 'no-cache');
    else if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
  }
  app.use(express.static(DIST_DIR, { setHeaders: staticCacheHeaders }));
  app.get('*', (req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(DIST_DIR, 'index.html'), (error) => { if (error && !res.headersSent) res.status(404).type('text/plain').send('The web app is not built (npm run build).'); });
  });

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => { res.status(err.status || 500).json({ message: err.status ? err.message : 'Server error' }); if (!err.status) console.error(err); });
  return app;
}

// The app without the remote relay or the local API: what most tests load.
const app = createApp();
module.exports = { app, createApp, DIST_DIR };
