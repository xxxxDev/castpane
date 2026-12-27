# Several Macs in one web app

One Castpane, the **hub**, lists other Macs beside its own on the Remote page. Each other Mac,
a **member**, runs Castpane too, joins the hub once with a one-time code, and from then on
keeps one connection *out* to the hub. A member needs no address, tunnel or account of its
own; it shows its screen only to the hub's admins, through the hub (or, with the direct link,
its video straight to the page that the hub let in).

## Joining

1. On the hub's Remote page an admin taps **Add another Mac**. The hub makes a code: 8 characters,
   for 10 minutes, used once. It is shown with the hub's address.
2. On the member, the setup assistant's first step offers **Show it in another Mac's
   Castpane** (no account or address then: permissions, then the address and code), and
   Castpane › Settings › **Other Macs** does the same later. The member's server opens `wss://<hub>/member`, sends `{t:"join", code, name}`, and the hub
   answers `{t:"joined", id, secret}`: a 32-byte secret it keeps only as a SHA-256 hash
   (`data/members.json`, 0600). The member keeps the secret in its own `data/member.json`
   (0600).
3. From then on the member connects with `{t:"hello", id, secret, name}`, and reconnects by
   itself, with back-off, when the link drops. Both sides ping every 30 seconds; a link with no
   answer by the next ping is closed, so one cut off without a word (behind a tunnel, say)
   comes back, and the hub lists that Mac offline meanwhile.

A member is opened through the hub's address. Its own Settings › Connection says so and
points to Other Macs (leave there to use it on its own); it shows the connection choices
again only while the member still has a connection of its own turned on, so that can be
turned off.

The hub needs a stable HTTPS address (own domain or Tailscale): a quick tunnel's address
changes at every start, so the hub gives no pairing code on one (`NO_PUBLIC_ADDRESS`). Removing a Mac on the hub (or **Leave** on the member) ends it: the
hash or the secret is deleted and the link closed.

## A session on a member

The page opens `/remote?pass=…&machine=<id>`. The pass and every check are the hub's, as for
its own screen. The hub sends `{t:"open", n}` on the member's link; the member connects its
own capture core, says hello with its own `host.token` (which never leaves the member), and
answers `{t:"opened", n}`. From then on binary messages carry the capture core's stream both
ways, each prefixed with `n` (4 bytes), so nothing from an earlier session is mixed in;
`{t:"close", n}` ends it.

- The page's messages go through the same allow-list as for the hub's own capture core.
- What comes from a member is checked before it reaches the page: JSON objects of the
  capture core's known types only, and thumbnails only as `data:image/…;base64` URLs. On a
  direct link its video and its messages come straight to the page, which checks the messages
  itself with the same rules (one file, `server/memberWords.mjs`, used by both), each rebuilt
  from its known fields; the link's own setting up stays the hub's way, and a message is at
  most 8 MiB. The page says so in its offer (`words: true`); to a page that does not, a member
  sends only its video and echoes by the link.
- One viewer at a time, across all Macs.
- The member's menu shows the viewer. **Stop Sharing Now** ends the session, and the hub may
  not open another for five minutes; **Pause** stops sharing until it resumes. Either way the
  hub shows the member as not sharing.
- The member checks what the hub sends too: the same allow-list as for a page, the clipboard
  at most once a second, an unlock try at most once every 3 seconds, and each clipboard use
  and unlock try in its own log.
- Sessions are in both Macs' logs and Activity: on the hub with the member's name, on the
  member with the hub's address.
- **The direct link** (docs/protocol.md) reaches the member itself, when the member says in
  its hello that it can (`direct: 1`; a member on an older version is answered by the hub, and
  the page stays on the socket). The page's offer, ICE candidates and echoes go through the
  hub (checked there) to the member, which makes the link and answers through the hub
  (checked there too: `rtc-answer`, `rtc-candidate`, `rtc-none`, `echo`). While it is open,
  the member's video and, to a page whose offer said `words: true`, its other messages come
  by the link, the page checking each with the hub's own rules (`server/memberWords.mjs`) and
  ending the link past 1000 of them a second; the link's setting up always comes through the
  hub. To an older page only the video and the answers to echoes come by the link. The page's input then
  goes straight to the member, which checks it as it checks the hub's: the same allow-list,
  600 a second (more ends the link, not the session), one large message a second (one too soon
  is answered busy), only the clipboard large, its capture core at most 4 MiB behind. The
  clipboard, unlock tries, force quits and the link's opening are in the member's log; the
  member also tells the hub (`{t:'used', n, action}` on its link, without the content, to a
  hub that said `notes: 1` in its welcome), so the hub's Activity shows each one too, with who
  and which Mac, at most 70 a minute. A bad message on the link ends the
  link, not the session.
- The member, asked for a link, opens a UDP port for that session and asks the STUN servers
  the page chose; through the link and its candidates it learns the viewing device's public
  and local addresses, as the hub's own link does.

## Standing in: when the hub is offline

Members are opened through the hub, so without it none can be reached. A member may be turned
into a **stand-in**: when the hub is offline, it serves the hub's own address, with the same
sign-in, until the hub is back. Only for a hub in own-domain mode, and only when its tunnel was
made by Castpane.

**Turning it on.** On the member, Castpane › Settings › Other Macs › **Stand In for That Mac…**.
Both Macs then show six digits; someone at each Mac allows it there, after seeing the same
number on both. The two Macs agree on a key (X25519; the member commits to its half before it
sees the hub's, so neither Cloudflare nor anything else between them can pick halves that show
the same digits, beyond a guess at one in a million for each pairing begun; the hub begins at
most 5 an hour for one Mac and 10 in all), and everything below goes sealed with it
(AES-256-GCM, numbered so nothing is replayed) on the member's link. Nothing of this is in the
web app or its API; only the person at each Mac can allow it.

**What it keeps.** A copy of the hub's accounts, sign-ins, passkeys, two-step secrets, trusted
devices, notification subscriptions, the list of members, the sign-in defence's record, the
keys that go with them (`data/secrets.json`, `data/push-keys.json`) and the tunnel's
credentials: what the hub itself needs to serve, and as sensitive. It is in `standby/` (0700,
files 0600, not encrypted further, kept out of Time Machine) on the stand-in, and kept up to date every few seconds while the link is up. Not
the hub's passwords in the clear (there are none), its Cloudflare certificate (`cert.pem`), its
logs or its keychain.

**Taking over.** The stand-in does so only when all of this holds: since its Castpane started, and
since it last slept, the hub has sent it what it keeps (so one that was asleep or off while
something was signed out on the hub does not bring it back); its link to the hub has been
down for 45 seconds (a minute more for each stand-in before it, in the order they were turned
on); the address answers three times in a row that Cloudflare has no connection to the tunnel
(error 530/1033; being offline itself, or any other answer, does not count); it is sharing; and
the hub was not turned off on purpose (below). It then starts a second server with the copy, on
the port ten above its own, and the hub's tunnel, with the same verified cloudflared.

**While it stands in**, signing in and out, and Remote to this Mac and to the members whose
links reach it, work as usual. Everything that changes an account, a passkey, two-step, trusted
devices, settings or the list of Macs is refused (423 `STANDING_IN`); the page says who stands
in, and Settings, at its foot, shows an administrator which Mac serves it. Sessions are in the stand-in's own Activity and
log (`data/audit/standby-audit.log`: user names and addresses), which stay when it is turned off.

**Letting go.** It stops as soon as its own link reaches the hub again; or the hub, which asks
its own address every 20 seconds who answers (proved both ways with a key only the hub and its
stand-ins have), finds a stand-in there, and the stand-in, stopping its tunnel for a moment, finds that the hub
answers (not only that the hub's server runs: less and less often while the hub's tunnel is
still down); or it finds so every 10 minutes when nobody is viewing. A viewer is disconnected then and
opens Remote again. The web app served meanwhile is the stand-in's own, so keep both Macs on one
version. Sign-ins ended on the stand-in are ended on the hub too; sign-ins made on
it are not kept, and that device signs in again.

**Turning it off.** **Stop Standing In…** on the stand-in, **Remove…** on the hub, removing the
member, leaving the hub or joining another deletes the copy. Choosing another connection on
the hub, or turning it off, tells the stand-ins first not to take over, until the hub is back
on its own domain; Castpane names the ones it did not reach, which may take over if they were
connected until just before. Quitting Castpane or shutting the Mac down does not: that is being offline.
A stand-in that is lost, or removed while it is offline, still holds the copy, and may still
take over, until it next reaches the hub: delete or rotate the tunnel in Cloudflare, change the password, sign every device out and renew two-step.

**What it does not cover.** Both Macs offline at once; a hub that is on and connected but whose
Castpane does not answer (Cloudflare then says something else); the hub's own screen while it
is away; and Tailscale or quick-tunnel hubs.

## Limits on the hub's side

- `/member` takes no cookies or pages: a message that is not the member protocol closes it.
- Joins: at most 20 wrong codes a minute in all and 5 from one address, then joins are refused
  for the rest of the minute; a code is spent by its first use, right or wrong. A member that
  knows its secret always gets back in.
- At most 8 connections from one address may wait to say hello; past 64 in all, the oldest waiting is let go.
- At most 32 members. A member's messages are limited in number (1000 a second), size (2 MiB)
  and bytes (64 MB a second); what it says reaches a page only rebuilt from known fields, and
  never faster than the page reads it. Its video on a direct link is bounded by the link
  instead (8 MiB a message on the page).
- A `members.json` that is not this account's private file is set aside and not trusted.
