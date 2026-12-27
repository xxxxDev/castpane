# Protocol

Three links make Castpane work:

```
browser ──HTTPS / WebSocket /remote──▶ server (Node, 127.0.0.1:47900) ──host.sock──▶ capture core (in Castpane.app)
                                          ▲
                Castpane.app ──/api/local/* + local.token──┘
```

The server relays between the page and the capture core. It reads the JSON the page sends,
checks its type against an allow-list and its fields against that type's (below), and passes on
a message rebuilt from the checked fields alone. Video comes back untouched.

## Process contract

Castpane.app starts the server with its bundled Node on `Contents/Resources/server/start.js`
and this environment:

| Variable                     | Meaning                                                                                                                                                                                                                                                                                                                                        |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `CASTPANE_HOME`              | `~/Library/Application Support/Castpane`. The server keeps its data in `data/` there.                                                                                                                                                                                                                                                          |
| `CASTPANE_PORT`              | The loopback port, `47900` by default.                                                                                                                                                                                                                                                                                                         |
| `CASTPANE_PUBLIC_ORIGIN`     | The address people open: `https://…` (tunnel, own domain, Tailscale), or empty for this Mac only. The server refuses to start on anything else, plain `http://` included.                                                                                                                                                                                         |
| `CASTPANE_WEB_DIST`          | The built PWA (`Contents/Resources/web`).                                                                                                                                                                                                                                                                                                      |
| `NODE_ENV`                   | `production`.                                                                                                                                                                                                                                                                                                                                  |
| `CASTPANE_EXIT_ON_STDIN_EOF` | `1`: stop when stdin closes (below). Without it the server ignores stdin.                                                                                                                                                                                                                                                                      |
| `CASTPANE_CONNECTION`        | Optional: `none`, `quick`, `domain` or `tailscale`. When it is not set the server reads `connection` from `config.json` in `CASTPANE_HOME`, again whenever that file changes. Only `quick` and `domain` (a Cloudflare tunnel) make the server take `CF-Connecting-IP` as the client's address; a missing or unreadable mode trusts no header. |

`CASTPANE_DEV=1` (with `NODE_ENV` other than `production`) also trusts the development ports
47901 and 47902 as origins; the app never sets it.

The server listens on `127.0.0.1` only. It writes one line when it is listening,
`Castpane <version>: http://127.0.0.1:<port>`, and exits on `SIGTERM` after closing the viewer
and its sockets (within 3 seconds). One server runs per folder (`data/server.lock`). The app
restarts it with backoff if it exits.

**stdin.** The app starts the server with a pipe as its stdin, keeps the write end open
without writing to it, and sets `CASTPANE_EXIT_ON_STDIN_EOF=1`. When the pipe closes (the app
quit or crashed and the system closed its end), the server writes `stdin closed (the app is
gone): stopping`, stops as on `SIGTERM` and exits 0, so it never outlives the app. Without
that setting, or when stdin is not a pipe or a socket (a terminal, `/dev/null`), the server
ignores stdin, so a tool that starts it with a pipe it has already closed does not stop it.

The app writes a fresh `host.token` and `local.token` (64 hex characters, mode `0600`) before
it starts the server. The server reads `host.token` at each remote connection and `local.token`
at each local request; it makes a `local.token` only when there is none, and never replaces one.

## The page ⇄ the server: `/remote`

1. `POST /api/remote/pass/passkey` → `{challenge, allow}` when the admin has a passkey, else
   `{challenge: null}`.
2. `POST /api/remote/pass` with `{passkey: {id, clientDataJSON, authenticatorData, signature}}`,
   or `{adminPassword, adminCode?}` → `{pass, expiresAt}`. Without either, the answer is 400
   with `code: "NEED_PASSWORD"`. Wrong password: `WRONG_PASSWORD`; wrong code: `WRONG_CODE`;
   passkey refused: `PASSKEY_REFUSED`.
3. `GET /api/remote/machines` → `{machines: [{id: "local", name, local: true, running}]}`.
   `running` is whether `host.sock` exists.
4. Open `wss://<host>/remote?pass=<pass>` with the session cookie. Refusals are plain HTTP
   answers before the upgrade: 401 (no or bad session), 403 (not an admin, bad pass, or a
   page from another origin).

On the socket, text frames are JSON in both directions, and binary frames are video from the
capture core. `POST /api/remote/pass/end` ends the admin's passes.

**The direct link.** Once the server's first message has come (before it, the server may not yet be
reading the socket, or have reached the other Mac, and an offer is lost) the page may offer a WebRTC data channel over it
(one per session; Settings › Remote › Direct link; for a Mac that joined this one the link is
made by that Mac, see docs/multi-mac.md):

| Message | Way | What |
| --- | --- | --- |
| `{t:"rtc-offer", sdp, stun, words}` | page → server, socket only | The page's offer (at most 16 KiB) for one channel labelled `castpane`; `stun` is `both` (Cloudflare's and Google's STUN) or `cloudflare`; `words: true` says the page checks a member Mac's messages on the channel itself. |
| `{t:"rtc-candidate", candidate, mid}` | both ways, socket only | ICE candidates (at most 1 KiB). |
| `{t:"rtc-answer", sdp, type}` | server → page | The server's answer. |
| `{t:"rtc-none"}` | server → page | This server has no direct link; the socket carries everything. |
| `{t:"rtc-close"}` | page → server, socket only | The page let the link go (it closed, or went quiet); the server closes its side and sends by the socket. Sent by pages from before; a page now connects again instead (below). |
| `{t:"echo", n}` | page → server → page | A round trip, answered the way it came (`n` a safe integer; `0` marks that the server has had everything sent by the socket before the page's input moves to the channel). |

While the channel is open the capture core's messages and frames, and the page's messages, go
by it (for a member Mac its messages too only when the offer says `words: true`, the page then
checking them as the hub does; see docs/multi-mac.md), each cut into pieces of at most 60 KiB: `[flags:1][bytes]`, flags bit 0
"more follows", bit 1 "JSON" (else a video frame); a piece saying more follows is always a
whole 60 KiB one, and both sides take at most about 8 MiB (the page) or 1 MiB (the server) a
message. The page's messages are checked as on the socket (on a member, by the member: see
docs/multi-mac.md). If the page's input waits more than 5 seconds for the echo that moves it
to the channel, the link is let go. If
the channel closes, or answers no echo for a few seconds, the page closes the socket too and
connects again by the server, to the same window or screen and mode: what was on its way by the
channel (a start, a size, a paste, their answers) cannot be told from what the socket still
brings, so none of it is carried over: keys and buttons already sent down are let go and the
picture stopped by the socket first, and input still held for the channel is dropped, not sent.
That connection and those in the next two minutes offer no channel. The old connection ends as
leaving does: on the Mac, the new viewer's requests wait until the old session's end has run (its
window put back, keys let go, the Mac locked again if it was unlocked from Remote), so the page
may then show the lock screen and ask for the Mac's password again. A server still takes
`rtc-close` from a page from before, which kept the socket and sent it instead. Otherwise the
socket stays for the whole session (sign-in, its checks, the end).

The socket's address may carry `page` (the page's name for this connection) and, when the page
connects again by itself (its channel gone, back in sight, a setting changed), `was` (the name of
the connection it follows); each is letters, digits, `-` or `_`, at most 64. A connection with
`was` is taken only if the current viewer is that connection or there is none: once another page
has taken over, it is told `{t:"closed", reason:"replaced"}` and closed, and the other page keeps
the Mac. A page told `replaced` or `ended on the Mac` connects again by itself no more. A server
from before ignores both.

The server adds two messages of its own:

| Message                                                                | When                                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `{t:"error", where:"host", code:"NOT_RUNNING", message:"not-running"}` | No capture core on `host.sock`, or no `host.token`.                                                                                                                                                                                                                                   |
| `{t:"closed", reason}`                                                 | The session ended. `reason` is one of `replaced` (another page took over), `ended on the Mac`, `page left`, `signed out`, `pass ended`, `host closed`, `no host`, `unknown message`, `binary from page`, `too fast`, `bad message`, `host backed up`, `bad frame`, `server stopping`. |

## The server ⇄ the capture core: `host.sock`

A Unix socket in Castpane's folder. Frames are

```
[kind: 1 byte][length: 4 bytes, big-endian][payload]
```

- kind `1`: a UTF-8 JSON object, at most a few kilobytes;
- kind `2`: video, `[flags: 1][timestamp µs: 8, big-endian][H.264 or HEVC Annex B]`; `flags & 1`
  marks a key frame. A picture that stops changing is sent again a few times, each copy sharper.

The server's first message is `{t:"hello", token}` with the contents of `host.token`. Anything
else, or a wrong token, closes the connection. The capture core serves one connection at a
time, the newest: a new one is served once the one before has finished ending (its keys let go,
its windows put back, the Mac locked again when it was unlocked from afar), and one accepted
before the connection served now, its hello read only after, is closed and never takes its
place. When that ending takes more than 20 seconds, the new one is told
`{t:"error", where:"hello", message:"busy", for}` and closed with nothing served; `for` is the
whole seconds since the connection before ended. The page says to connect again in a moment,
or, past a minute, that the Mac is stuck ending and that Castpane is to be quit and opened
again there, with a Retry: it never connects again by itself. A clean-up still going after 20
seconds no longer holds what matters most: the keys and buttons left held are let go of,
nothing more of the picture is sent and the Mac is locked again, then and when Castpane stops.
The connection before has still not ended by that, and a new one stays refused until it has.
The server accepts frames up to 8 MB.

### From the page (allow-listed)

Coordinates `x`, `y` are numbers from 0 to 1, fractions of the picture. A type not in this
table closes the session (`unknown message`). A message of a listed type is passed on as `t`
plus the fields below and nothing else; one whose fields fail these checks is dropped without
closing the session.

| `t`           | Fields                                                                                                                                                                                                     | Meaning                                                     |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- |
| `status`      |                                                                                                                                                                                                            | Ask for the permissions state again.                        |
| `permissions` |                                                                                                                                                                                                            | Show macOS's permission prompts on the Mac.                 |
| `list`        | optional `thumb` (integer, 160 to 800)                                                                                                                                                                     | List what can be shown, with thumbnails `thumb` wide (320 if not given).                                     |
| `shots`       | `ids` (1 to 4 distinct window ids); optional `thumb` (integer, 160 to 2400 on a Mac that says `wideShots`, 1200 on one from before; 1200 if not given) | Pictures of those windows now, `thumb` wide, answered `{t:"shots", items:[{id, thumb}]}`; a window with none (gone, in the Dock) is left out, as is a picture over 400 KB, and the answer stops at 1.4 MB in all. CastpaneOS asks for the windows not in front each second. |
| `start`       | `kind` (`display`/`window`), `id` (integer, 0 to 2³²−1); optional `maxWidth` (integer, 320 to 3840), `fps` (integer, 10 to 60), `bitrate` (integer, 500 000 to 40 000 000, for a 1920 × 1080 picture; a larger one gets more), `codec` (`h264` or `hevc`), `cursor` (boolean: the Mac's pointer drawn in the picture; drawn if not given), `sn` (integer, 1 to 2³¹−1: this start's number, sent to a Mac that says `startNumbered`) | Show one display or window. A window wholly on one display is shown as its app shows it there, cut to the window: its alerts, sheets and menus over it, and the app's other windows over that place, come in the picture; what reaches past the window is cut off, and other apps' dialogs (a system permission prompt) are not in it. Moved partly off its display or to another one, the picture starts again; a window not wholly on a display is shown alone. A window is brought forward as a click on its Dock icon does it (to its desktop, out of the Dock); when the picture stops or turns to something else, it goes back out of sight as it was and the app that was in front comes back. Each `start` is answered once, `started` (naming what it started) or an `error` with `where: "start"` (naming nothing), in the order they came; the Mac also starts a picture again by itself (its window's cut, its display's size) with a `started` of its own. A Mac that says `startNumbered` gives a start's `sn` back in its answer and marks what it started by itself `own: true` (an error of that too): the page then takes an answer as that start's by its number, never by its place in the order or by what it names, and an answer marked `own`, or with a number of no start on its way, as no start's answer. With no numbers (a Mac from before, or a hub from before on the way, which drops them: the first answer without one ends their use on that connection) the page pairs as follows. The page keeps every start sent until its answer comes, even one it stopped waiting for after 10 seconds, sends the next only once the one before is answered or late (only the newest choice made meanwhile; one superseded before it is sent is never sent), shows only the answer of the last one sent, and takes a `started` of another picture than the oldest on its way, or with none on its way, as the Mac's own: not drawn as the one wanted, which is asked for again once; turned to another again within 30 seconds, it is not asked for by itself a second time: the page says so, with a button that asks for the one wanted again on the same connection. A last start never answered is said, with a way to try again on a new connection. A picture shows with its first frame drawn after its `started`, not with its `config`. |
| `stop`        | optional `keep` (boolean) | Stop the picture. With `keep: true` (CastpaneOS's desk, another of its windows coming to the front) a window made a size by `fit` is left so, to be put back with the rest. |
| `ack`         |                                                                                                                                                                                                            | One frame was shown (the core keeps at most three unshown). |
| `key-frame`   |                                                                                                                                                                                                            | Send a key frame next.                                      |
| `move`        | `x`, `y`                                                                                                                                                                                                   | Move the pointer.                                           |
| `button`      | `b` (0 left, 1 right, 2 middle), `down` (boolean), `x`, `y`                                                                                                                                                | Press or release a button.                                  |
| `scroll`      | `dx`, `dy` (finite pixels, at most 10 000 either way), `x`, `y`                                                                                                                                            | Scroll at a point.                                          |
| `key`         | `code` (a `KeyboardEvent.code`: a capital letter, then 1 to 31 letters or digits), `down` (boolean), `mods` (optional; each of `shift`, `ctrl`, `alt`, `meta` at most once; passed on as `[]` when absent) | Press or release a key.                                     |
| `text`        | `s` (1 to 4000 UTF-16 units; the page sends longer text in pieces)                                                                                                                                         | Type text (any script, emoji included).                     |
| `probe`       | `x`, `y`, `n` (integer, 0 to 2³¹−1)                                                                                                                                                                        | Is there a text field at this point?                        |
| `clipboard-get` |                                                                                                                                                                                                          | Send the Mac's clipboard text. `n?`: the request's number (1 to 2³¹−1), given back in the answer by a Mac whose `status` has `numbered: true`. At most one clipboard request a second; each is logged and shown in Activity. |
| `clipboard-set` | `s` (1 to 100 000 UTF-16 units)                                                                                                                                                                          | Put this text on the Mac's clipboard. `n?` as for `clipboard-get`.                       |
| `apps`          |                                                                                                                                                                                                          | The Mac's apps, for the home.                               |
| `icons`         | `bundles` (at most 40 bundle ids)                                                                                                                                                                        | Their icons; the page keeps them.                           |
| `launch`        | `bundle` (a bundle id: letters, digits, `.` `_` `-`, at most 200); optional `newWindow` (boolean: the app's menu item for ⌘N pressed, started first if not running; answered `launched` with `newWindow`)                                                                                                                                        | Start or bring forward one of the apps `apps` lists; any other is refused.|
| `fit`           | `id` (a window), `width`, `height` (points, 240 to 8000); optional `keep` (boolean) | Make the window this size (the device's shape), kept inside its display; it is put back on `unfit`, on `stop`, when the page leaves, or when another window or a display is started. `n?` as for `clipboard-get`, given back in `fitted`. With `keep: true` a window made a size before is left so rather than put back, and all are put back together on `unfit`, a `stop` without `keep`, or when the page leaves. |
| `unfit`         |                                                                                                                                                                                                          | Put the windows made a size back as they were. |
| `close`         | `id` (a window)                                                                                                                                                                                          | Close the window, as its close button.                      |
| `minimize`      | `id` (a window)                                                                                                                                                                                          | Put the window in the Dock, as its yellow button.           |
| `raise`         | `id` (a window)                                                                                                                                                                                          | Bring the window forward as a click on it in the Mac's Dock does (out of the Dock, its desktop shown), with no picture of it started; nothing puts it back. Sent only to a Mac whose `status` has `raise: true`. |
| `quit`          | `bundle` (as for `launch`), optional `force`                                                                                                                                                               | Quit the app as ⌘Q does (an app with unsaved documents asks on the Mac); with `force: true`, as Force Quit does, nothing asked or saved. The Finder and Castpane are refused. |
| `dock`          |                                                                                                                                                                                                          | The apps in the Mac's Dock.                                 |
| `dock-open`     | `index` (0 to 63) with the `name` it had there, or `trash: true`, exactly one                                                                                                                                                          | Open the folder or file at this place in the last `dock` answer's `others`, if it is still the one of that `name` (the Mac reads its Dock again and opens only what it lists: the Finder shows a folder, a file opens as a double click would, so an app runs and a script runs in Terminal, an app not in `apps` too), or the Trash in the Finder. Never a path. Answered with `dock-opened`. |
| `unlock`        | `s` (the Mac's login password, 1 to 256 UTF-16 units)                                               | Typed into the lock screen when the Mac is locked, then Return; answered with `unlocked`. Never logged. At most one every 3 seconds. |

### From the capture core

| `t`       | Fields                                                                                                          | Meaning                                                                     |
| --------- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `status`  | `screen`, `accessibility`, `version`, `host`, `windows`, `raise`, `numbered`, `wideShots`, `startNumbered`                                              | Which permissions it has, and with `windows: true` that it knows `minimize`, `quit` and `dock` (a page asks for them only then). `raise: true`: it knows `raise` too. `numbered: true`: it gives a request's `n` back in its answer (`clipboard`, `clipboard-set`, `fitted`), so a page tells a late answer from the one it waits for; a Mac from before gives none, and the page then keeps to one clipboard request at a time and counts each window's `fit` answers owed. `wideShots: true`: it takes `shots` up to 2400 wide. `startNumbered: true`: it gives a `start`'s `sn` back in `started` or its `error`, and marks its own starts `own`. Sent after the hello.                             |
| `list`    | `items: [{kind, id, title, app, bundle, width, height, thumb, here, dock, minimized, desk: {id, number, display, fullscreen, current}}]` | Displays and windows, by desktop. With several displays, one more `display` item, `id` 0 and `all: true`: every display at once, side by side as arranged. |
| `started` | `kind`, `id`, `width`, `height`, `fps`, `sn?`, `own?`                                                           | The picture started: for the `start` numbered `sn`, or (`own: true`) by the Mac itself. |
| `config`  | `codec` (`avc1.…` or `hvc1.…`), `width`, `height`                                                               | The decoder configuration, before the first key frame.                      |
| `stopped` | `reason`, `closed` (true when the window shown was closed)                                                      | The picture stopped (the window closed, …).                                 |
| `focus`   | `editable`, `caret?`, `initial?`                                                                                | After a click: whether a text field has the focus, and where its caret is.  |
| `caret`   | `caret: [x, y, w, h]`                                                                                           | The text caret moved.                                                       |
| `probe`   | `editable`, `n`                                                                                                 | The answer to a `probe`.                                                    |
| `clipboard` | `s?`, `truncated?`, `empty?`, `concealed?`, `n?`                                                                    | The answer to `clipboard-get`: the text (at most 100 000 UTF-16 units), or none; text a password manager marks concealed or transient is never sent. |
| `clipboard-set` |                                                                                                           | `n?`: the text is on the Mac's clipboard.                                         |
| `clipboard-busy` | `n?`                                                                                                     | From the server, not the Mac: a clipboard request within a second of the last was not passed on (with that request's `n` when it had one; none for one refused before it was read, by size). |
| `apps`          | `apps: [{bundle, name, running}]`                                                                         | Installed and running apps (at most 300).                                   |
| `icons`         | `icons: {bundle: "data:image/png;base64,…"}`                                                              | The icons asked for, 64 × 64.                                               |
| `launched`      | `bundle`, `ok`                                                                                            | The answer to `launch`; its window comes in the next `list`.                |
| `quit`          | `bundle`, `ok`                                                                                            | The answer to `quit`: `ok` means the app was asked to quit (it may still ask on the Mac and stay); the next `list` follows. The Finder and Castpane are refused.                              |
| `dock`          | `apps: [{bundle, name, running, kept}]`, `others: [{name, kind}]`, `trash`, `trashTitle`                                | The apps kept in the Dock in its order (`kept`), then the others running; only apps `apps` would list. `others`: the folders and files kept at the Dock's right, in its order, at most 64 (`kind` is `folder` or `file`; items with a file URL that exist, a mounted network disk's too, never their paths); `trash: true` always; `trashTitle`, the title of its Finder window in the Mac's language, left out when not known. A Mac from before sends neither, and is not asked `dock-open`. |
| `dock-opened`   | `ok`, and `name` or `trash: true`                                                                                                      | The answer to `dock-open`: whether it was opened, with the `name` asked for (or `trash: true`), as a late answer may come after another request (a Mac from before does not say); a new Finder window comes in the next `list`. `asking: true` (with `ok: false`) when it has not opened within three seconds, or another is still opening: macOS may be asking on the Mac whether Castpane may reach that folder; the outcome then comes again with `late: true`. |
| `fitted`        | `id`, `ok`, `width?`, `height?`, `n?`                                                                           | The answer to `fit`: the size the window took (an app may keep a larger one).|
| `locked`        | `locked`                                                                                                  | Sent when the Mac locks or unlocks (not at first while unlocked), so the page can ask for its password. |
| `unlocked`      | `ok`, `busy?`                                                                                             | The answer to `unlock`: whether the Mac unlocked (`busy`: a try too soon after the last). |
| `error`   | `where`, `message`, `sn?`, `own?`, `for?`                                                                       | Something failed (`where: "start"`, `message: "gone"` for a closed window, with that `start`'s `sn`, or `own: true` for a start of the Mac's own; `where: "hello"`, `message: "busy"`: not served, the connection before is still ending, for `for` seconds so far). |

## The app ⇄ the server: `/api/local/*`

Answered only from `127.0.0.1`/`::1`, to Host `127.0.0.1:<port>` or `localhost:<port>`, with no
`Origin`, cookie or forwarding header, and with `Authorization: Bearer <local.token>`. Otherwise
404 (not local) or 401 (bad token).

| Request                                        | Answer                                                                                                                                                                                                                                                                              |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /api/local/status`                        | `{version, users, admins, viewer: {username, since} \| null, sessions, publicOrigin \| null}`. `users` counts active accounts; `admins` counts the active admin accounts with no change pending, as `/accounts` lists them; `sessions` counts live sign-ins.                                                                                                         |
| `POST /api/local/setup` `{username, password}` | 201 `{user}`: the first admin. 409 `{code: "ALREADY_SET_UP"}` once an active account exists (disabled and deleted ones from an earlier version do not count); 409 `{code: "NAME_TAKEN_BY_OLD_ACCOUNT"}` for a name such an old account keeps. 400 for a name with `< > "` or a password under 8 characters.                                                                                                                                |
| `GET /api/local/accounts`                     | `{accounts: [{id, username, name, wizard}], deletes: {listed, others}}`: the active admin accounts with no change left pending, by name; `deletes` counts what a keep deletes, the listed ones but one and every other account not listed; `wizard` marks the setup assistant's when the audit log still says which it was. |
| `POST /api/local/accounts/keep` `{id}`         | `{kept, removed: [id], failed: [...]}`: keeps that admin account and deletes every other account. 400 `{code: "NOT_AN_ACTIVE_ADMIN"}` for an id that is not an active admin account. |
| `GET /api/local/activity?limit=50`             | `{items: [{at, kind, username, ip?, method?, machine?, reason?, seconds?, count?}]}`, newest first, at most 200. `kind` is `remote-open`, `remote-end`, `clipboard-read`, `clipboard-write`, `unlock`, `sign-in` or `account-removed` (an account from an earlier version: a member deleted at start, `reason: "not-an-admin"`, or one not kept, `reason: "one-account"`); `machine` is another Mac a session was on; `count` is a run of the same clipboard use or unlock try. |
| `GET /api/local/member`                        | `{state, hub}`: this Mac's link to another Mac it joined; `state` is `off`, `connecting`, `connected` or `removed` ([multi-mac.md](multi-mac.md)).                                                                                                                                  |
| `POST /api/local/member/join` `{hub, code}`    | `{hub}` once joined; 400 for an address that is not `https://` or a code out of shape, 403 `REFUSED` for a wrong, used or old code, 502 or 504 when the other Mac cannot be reached.                                                                                           |
| `POST /api/local/member/leave`                 | `{ok: true}`: the link closes and what it kept is deleted.                                                                                                                                                                                                                         |
| `GET /api/local/standby` | `{member, hub}`: standing in ([multi-mac.md](multi-mac.md#standing-in-when-the-hub-is-offline)). `member`: `{on, ready, hold, at, active, since, tunnel, problem, ask: {digits \| null, allowed} \| null, viewer}`; `hub`: `{macs: [{id, name, online, haveAt}], asks: [{id, name, digits, allowed}], problem}`. |
| `POST /api/local/standby/{ask,allow,cancel,off,tunnel}` | On the member. `allow` takes the `{digits}` shown; `tunnel` `{running}` says whether the app runs the tunnel and answers `{run}`, whether it should. |
| `POST /api/local/standby/hub/{allow,refuse,off,stand-down}` | On the hub. `allow` takes `{id, digits}`, `refuse` and `off` `{id}`; `stand-down` tells every stand-in not to take over, before the hub gives its address up. |
| `POST /api/local/end-viewer`                   | `{ended: true \| false}`: the viewer is disconnected (`closed`, reason `ended on the Mac`), every pass ends, and the sign-in the viewer used is signed out; also when their connection had already closed. The app calls it, then stops the capture core (Stop sharing now, Pause). |

## Notifications

When a viewer is let in, every active admin's devices get a Web Push notification:
"Castpane: remote session opened", "_name_ is viewing this Mac from _address_". A tap opens the
app. Turning notifications off in **Settings** on a device stops them there; the account-wide
`remote` preference (`PUT /api/push/preferences`) stops them on every device.
