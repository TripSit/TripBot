# Guest support webchat

The website replaces WidgetBot with an account-free conversation backed by the
existing `TRIPSIT` ticket system. Volunteers work in Discord. A guest chooses a
name and supplies the existing triage/situation fields; their browser can access
only the private support thread associated with its session.

## Configuration and deployment

Apply `20261209180000_guest_webchat` with the normal Prisma migration deployment
before starting the updated bot. Regenerate the primary Prisma client during the
normal build. The new tables store session metadata and delivery IDs, never intake
or transcript text. Existing user/ticket rows and Discord member role flows are
preserved. No command-definition registration change is needed.

Runtime settings in TripBot:

| Variable | Meaning |
| --- | --- |
| `WEBCHAT_ENABLED` | Exactly `true` enables guest API access; defaults off |
| `WEBCHAT_ORIGIN` | Exact canonical website origin, without a trailing slash; use HTTPS in production |

Use the website origin (for example `https://tripsit.me`), not the API hostname.
The browser calls same-origin `/api/v2/webchat/*`; the reverse proxy must send
those requests to TripBot. Existing Compose routing captures `/api` on the website
hostname. Staff website authentication keeps its separate `/api/staff` exception.
For local website development, proxy this namespace to the local TripBot API.
Do not expose webhook URLs, bot tokens, or raw session secrets to JavaScript.

Use the guild's existing `/setup tripsit` configuration. TripBot requires access
to its configured support text channel and staff coordination text channel. The
bot needs ViewChannel, ReadMessageHistory, CreatePrivateThreads,
SendMessagesInThreads, ManageThreads, and ManageWebhooks on support. Grant the
normal send/embed/pin permissions used by the existing helper system too.
At least one configured support role must have ViewChannel, ManageThreads, and
SendMessagesInThreads so helpers can discover private support threads. Roles
cannot be invited as thread members. Keep the coordination channel restricted to
staff. Message Content intent must be enabled in the Developer Portal; TripBot
already requests it alongside GuildMessages and Guilds.

Deploy the backend/migration and website together, then enable against the exact
canonical origin after a development-guild check. No CI/CD files or application
Node versions were changed for this feature. Production deployment and the
production migration were not performed as part of implementation.

## Flow and access

- Opening the page creates nothing: `GET /api/v2/webchat/session` without a
  cookie answers `NEW` (or `UNAVAILABLE`, or the pause/ban answer) without
  storing anything. The visitor's first `POST /request` creates the session
  and cookie (counted against the session-creation limit), so page views
  neither fill the database nor use up a shared network's ten-per-hour session
  budget. An unknown or expired cookie still gets 401.
- `POST /api/v2/webchat/session` bootstraps a guest cookie. A present but invalid or
  revoked cookie is rejected instead of silently replacing the identity. An explicit
  `{ "restart": true }` can replace a missing/expired cookie record, an archived or ended request,
  or a request that never finished opening.
  A conversation that ended (the guest pressed “I’m good now!”, or the schedule
  archived it) is picked back up while its support thread still exists, as for
  Discord members who ask for help again: the same thread is unarchived and
  unlocked, the ticket reopens with a fresh archive and deletion clock (and the
  session's expiry with it), TripBot greets the guest in the thread, and the team
  is told where it coordinates, with a ping if the guest was away more than five
  minutes. The answer is then the open conversation, not `NEW`. Only when there's
  no thread left (or the reopen can't be done) does an ended request get a new
  session and a fresh intake; the previous ticket remains on its original
  deletion schedule. Network bans and new-request pause mode still apply. Active sessions
  are resumed and support-team revocations cannot be bypassed with this option.
- `GET /api/v2/webchat/session` resumes the current ticket and returns a bounded
  snapshot of its latest 100 messages, excluding TripBot’s setup/welcome messages.
  `writable` says whether the guest can send messages (a team-resolved
  conversation can). `attentionAt` is when a volunteer pressed **Get their attention**, for two minutes after
  (otherwise null): the website plays a sound and flashes its tab once for each new value. The `intake` summary is read from the existing welcome (or its pin when it leaves
  recent history); no intake database fields are added. Browser polling is five seconds apart,
  with backoff on failure and hidden tabs. Gateway events invalidate the display
  cache; periodic fresh Discord reads recover missed events and edits/deletes.
- Before a visitor writes a request, `GET` and `POST /session` answer `UNAVAILABLE`
  instead of `NEW` if no conversation could be opened now: the bot is offline,
  or the support channels, roles or permissions are wrong. The website then
  shows its backup chat. The check is cached for a minute (15 seconds after a
  failure). An open conversation is not affected.
- `POST /api/v2/webchat/request` accepts `displayName` (1–32 characters), `triage`
  (up to 120; optional for non-substance requests), and `intro` (1–1,100). It
  checks the support setup again before anything is written, answering 503 with
  `code: "UNAVAILABLE"` if it fails.
- `POST /api/v2/webchat/messages` accepts `text` (1–2,000) and a UUID v4
  `requestId`. Discord delivery is via a dedicated parent-channel incoming
  webhook, targeting only the stored thread. Mentions and link previews are
  disabled, so a guest's links never unfurl images in front of volunteers.
  Guests can only send text: the webhook never sends files or embeds, and the
  conversation never shows pictures on a guest's message.
- `GET /api/v2/webchat/media/<message ID>/<index>` serves a picture a volunteer
  shared: an image attachment (PNG, JPEG, GIF or WebP; never SVG), or the
  picture or GIF Discord previews for a posted image link, whose link is then
  left out of the message text. Messages list these as `media` (kind, name and
  size only). TripBot reads the message from the guest's own thread again and
  fetches the file itself, only from Discord's CDN and media proxy, without
  following redirects and up to 8 MB, so the guest's browser never connects to
  Discord and Discord's expiring links don't matter. Files are served inert
  (`nosniff`, a sandboxing CSP) and cached privately for an hour, with their own
  per-session limit of 120 a minute.
- `POST /api/v2/webchat/resolve` is the guest's “I’m good now!”. It closes the
  ticket and blocks guest sending before archiving/locking in Discord. As for a
  Discord member, TripBot posts “<name> (web guest) has indicated that they no
  longer need help!” in the thread and where the team coordinates. A failed
  Discord operation can be retried.
- `GET /api/v2/webchat/privacy` returns guest-visible session data and the latest
  conversation snapshot without access secrets or internal routing IDs.
- `DELETE /api/v2/webchat/session` deletes the guest's support thread, delivery
  records, and chosen name, and replaces the session's secret so the browser's
  cookie no longer opens anything. The staff discussion thread, coordination
  announcement and the session's network record are kept for dealing with abuse
  (moderators can still ban the network), with a note to staff that the guest
  deleted the conversation. The ticket row stays, closed, so the normal
  retention schedule deletes those staff records and then the guest's remaining
  rows. A session that never asked for help is removed at once. Deletion while
  the conversation is still opening is refused (409), as thread creation runs
  outside the guest lock. Discord cleanup precedes database changes; errors
  preserve retryability.

All routes derive authorization from a hashed opaque secret in an HttpOnly,
SameSite=Strict, host-only cookie (Secure on HTTPS; `__Host-` on HTTPS).
Display names are not identities, need not be unique, and never link to existing
Discord accounts. Every operation verifies the configured guild and ticket owner;
thread reads also verify the private-thread type and support parent. Caller-supplied
thread/ticket IDs are ignored. Responses are private/no-store and noindex. Mutations
require the configured exact Origin. Authenticated read/write limits are per
session; anonymous access and session creation have IP limits.

The existing helper buttons dispatch a guest variant using `web:<session UUID>`:
ownership, separate private staff discussion, backup, and team resolution are
supported, plus Block guest. Actor membership/roles are fetched fresh. As for
Discord members, team resolution marks the ticket resolved, restarts its archive
and deletion clock (and the session's expiry with it), tells the guest they can
keep talking or press “I’m good now!”, and leaves the thread open: only the
guest ending the chat, Block guest, or the archive schedule ends it. Blocking
revokes the session before Discord work and does not wait on thread renaming.
Guest webhook messages bypass message commands and public chat bridges. Staff
notes belong in the meta thread; all ordinary support-thread replies are visible
to the visitor. The initial staff announcement contains only helper role pings
and the thread link, keeping intake inside the support thread.

## Failure and retention behavior

Session creation is reserved in PostgreSQL before Discord work. Refresh/retry
cannot create a second ticket for the same session. Completed creation can recover
from a restart before the readiness write, even after it was reported as failed.
Partial creation older than two minutes is reported as failed. The visitor can
then try again with `POST /session` and `{ "restart": true }`: the failed
request is closed and its partial support thread deleted first, so nobody
answers into a thread the visitor can no longer see. The website also offers
its backup chat.

PostgreSQL advisory locks serialize guest sends, resolution, and helper controls.
A delivery ID is reserved before posting. If Discord rejects the message (a 4xx
answer), nothing was posted: the reservation is removed and the API answers 502
with `code: "NOT_SENT"`, so the website keeps the text for the visitor to send
again. If there was no answer, or a Discord server error, the message may have
been posted, so the request is reported uncertain (202) and never resent
automatically. The website's delivery check repeats the same request ID: the
server then looks in the thread for a message from the guest webhook with the
same text, posted since 15 seconds before the reservation. If found, its ID is
recorded and the message counts as sent. If it is not there and 15 seconds have
passed, the reservation is removed and `NOT_SENT` returned.

The existing five-minute unanswered-request reminder supports guest tickets without
mentioning a nonexistent Discord user or directing them to inaccessible rooms.
Guest tickets use the existing three-day archive/six-day deletion schedule in
production (15/30 minutes in development), measured from creation. Resolution
does not extend guest retention. Ticket deletion also purges guest identity and
delivery records; unused guest sessions expire after six days. Message snapshots
are in memory only, bounded to 200 threads, and purged after expiry. No transcript
or intake content goes to database fields, application logs, analytics, or AI.
Privacy disclosure is included in `/privacy`, README, and the webchat interface.
Confirm published privacy-policy text matches before public rollout.

Volunteers' images and GIFs are shown (see `/media` above); other attachments
show a placeholder. Guests send text only. No reactions, DMs, voice,
cross-device recovery, or other channels.
Clearing cookies loses access. Discord account bans do not identify anonymous
visitors; session revocation and IP/session limits are the available controls.
Rate-limit/cache state is process-local: use a single API/bot process for this
version and add a shared limiter/cache before horizontal scaling.

## Verification

Verified on 2026-12-09 in the existing development guild with synthetic messages:

- Parent-channel webhook posts into a bot-created, non-invitable private thread;
  bot readback confirms delivery. Archived and even locked/archived threads can
  accept webhook posts: application-level closed-state enforcement is required.
- Actual migration applied to a disposable local database has no Prisma schema
  drift. No existing bot database was migrated or reconfigured.
- Real shared intake creates separate private `TRIPSIT` tickets for two guests
  with the same name. Webhook delivery, deduplication, Gateway content, and
  conversation isolation pass.
- Existing ownership, staff discussion, backup, and resolution controls work for
  guests; staff notes stay out of webchat. Closing blocks guest sends. Explicit
  deletion removes the support thread, the guest's name, delivery IDs and browser
  access, and keeps the staff discussion for retention.
- The test script removes its temporary channels, helper role, and database.

To repeat the opt-in integration check inside the development container:

```sh
npx prisma migrate diff --from-empty --to-schema src/prisma/tripbot/schema.prisma --script --output /tmp/webchat-schema.sql
node scripts/verify-guest-webchat.cjs
```

The script refuses production, any guild except the repository's development
guild, and any database host except the local `tripbot_database` container.
It requires permission to create a temporary database/channel/role. It uses
synthetic bot-authored helper replies; no human volunteer participates.

Targeted Vitest coverage includes guest API validation/authorization, thread
scope, retries/uncertain delivery, closure/revocation, interrupted creation,
shared helper creation, reminders, and retention regressions. Run these from the
container, then run `npx tsc --noEmit` and targeted ESLint:

```sh
npx vitest run src/api/webchat.service.test.ts src/api/webchat.routes.test.ts src/discord/tests/utils/tripsitme1.test.ts src/discord/tests/utils/tripsitme2.test.ts src/discord/tests/utils/tripsitme3.test.ts src/discord/tests/utils/tripsitResponseReminder.test.ts src/global/tests/utils/timer.test.ts --silent
```
Guest intake is one pinned embed with “What they've taken” and “Their issue”, plus role mentions. Actual team role alerts remain in staff coordination. The context checkbox is visible and unchecked by default; the local counter is only read or updated after opt-in, and only opted-in requests are counted. Disabling or resetting clears it. An opt-in `browserContext` accepts `requestNumber` (integer 1–1,000,000) and `utcOffsetMinutes` (integer ±840). The local time is derived from server time and that offset, with no timezone/city lookup. Both fields are browser-reported, resettable context rather than a verified person history. No aggregate history or new identifier is stored in the database. Shared snapshots remain in Discord until normal conversation cleanup and appear in the guest privacy export. Legacy pinned welcomes remain supported.

## Moderator abuse controls

Run `/webchat` in the configured support guild with **Ban Members** permission. Membership and permissions are fetched
fresh for each action. Replies are private unless `ephemeral:False` is explicitly selected.

The pinned request at the top of each guest support thread, the team's announcement of it in the coordination
channel and the staff discussion thread have three buttons.

- **🔔 Get their attention** is for a guest who has gone quiet, perhaps in another tab. Anyone on the support team
  can use it (tripsitters, Helpers and members with Manage Threads). TripBot records when it was pressed and posts
  "*Name* is checking in: are you still there?" in the thread, so the guest sees it in their conversation. If their
  page is open it plays a short chime and, if they're in another tab or app, flashes its tab title and icon until
  they come back; a page opened within two minutes alerts too. The reply says whether the page was connected. It
  can be pressed once every 30 seconds per guest. Visitors can turn the chime off on the page.

The other two are for tripsitters and anyone with Ban Members (not Helpers):

- **Ban from webchat** asks why in a form, then does what `/webchat ban` does: bans the network, revokes the session
  and closes the conversation. The reason is kept with the ban and posted, with the ban ID and who banned, where the
  team coordinates. A guest session with no network on record is revoked instead (that browser only).
- **Pause webchat** is for someone banned coming straight back from another network. It asks for how long (15
  minutes, 1 hour, 6 hours or 24 hours), what to stop (new requests, the default, so people already talking to the
  team can carry on; or everything) and, optionally, why. Webchat opens again by itself at that time. It won't
  change a pause already in force; a moderator can, with `/webchat pause` or `/webchat resume`.

Every ban and pause, from a button or a command, alerts moderators: a message in the moderators' room that pings the
moderator role, and the same record in the mod log (`channel_moderators`, `role_moderator` and `channel_mod_log` in
the guild settings; any that isn't set is skipped). Ban alerts include the reason, the ban ID, the thread and the
`/webchat unban` command. Requests opened before these buttons existed don't have them; use the commands there.

- `/webchat status` shows the current mode, when a timed pause ends, and the active ban count.
- `/webchat pause mode:NEW_REQUESTS_PAUSED` stops new intakes and sessions while existing conversations continue.
- `/webchat pause mode:ALL_PAUSED` stops guest reads and messaging as well as new requests.
- `for:` (15 minutes, 1 hour, 6 hours or 24 hours) makes either pause end by itself. Without it, a pause lasts until
  `/webchat resume`.
- `/webchat resume` reopens webchat. Pauses, and when a timed one ends (`webchat_controls.paused_until`), survive bot
  restarts.
- `/webchat ban confirm:True thread:<private support or staff thread> reason:<why>` blocks the network captured by that guest
  session and closes the conversation. Omit `thread` when running inside that guest's support/staff thread. The
  confirmation acknowledges that other people sharing the network can also be blocked. A failed Discord closure
  does not roll back a committed network ban. Existing **Block guest** buttons only revoke that browser session.
- `/webchat bans` lists the latest ten active ban IDs, creation dates and reasons, never IPs or network hashes.
- `/webchat unban id:<ban UUID>` deletes that ban. Closed conversations remain closed; a visitor may delete their
  old conversation and start again after an unban. Use the saved ID from the ban response for older bans.

Deploy `20261210020000_webchat_abuse_controls` and supply `WEBCHAT_ABUSE_SECRET` before starting the updated backend.
Generate a random 32-byte secret as 64 hex characters and keep it stable, private and backed up. Rotating or losing
it invalidates matching of existing network bans for new sessions. Never copy the secret into source control.
The API fails closed for new chat access if it is missing; cookie-owned privacy access/deletion still works.

The network key uses Express `req.ip`, not an arbitrary `CF-Connecting-IP` header. The deployment must strip untrusted
forwarding headers, accept Cloudflare forwarding headers only from trusted Cloudflare proxies, and prevent direct
public access to the backend. Verify the real client address and forged-header resistance before enabling bans.
Node's [SocketAddress parser](https://nodejs.org/docs/latest-v22.x/api/net.html#socketaddressparseinput) canonicalizes
validated IP addresses; IPv4-mapped IPv6 matches IPv4, and IPv6 interface addresses share a /64 ban.

The moderation database stores only a keyed, guild-scoped network hash, actor Discord ID, the staff-written reason
and creation time for active bans (`20261211180000_webchat_ban_reason` adds the reason).
Reasons are for staff: write why, not what the guest said. Session network bindings follow normal ticket retention; a guest deleting their conversation does not remove
the binding, so moderators can still ban an abusive network afterwards. Bans are separate, pseudonymous moderation
records, retained until removed; browser storage clearing and conversation deletion do not lift them. Privacy access,
conversation deletion and ending a conversation remain available while restricted. The browser shows support resources
and an explanation during pauses/blocks. Network bans can affect shared networks and can be evaded with a different
network; the full pause is the fallback during an attack. The optional browser counter is never a ban signal.

## Team test page

The website's `/team/webchat` shows this chat to signed-in members with the TeamTripSit role, whatever its
`WEBCHAT_MODE` says, so the team can try it before guests do. Its server asks `POST /api/v2/team/webchat-test`
(Keycloak token; the role is checked against Discord) for a pass, and the page sends it with the guest request. A
request with a valid pass:

- stores the member's Discord ID as `test_by` on the session;
- alerts Tripsitters only, never Helpers: the new request, the five-minute reminder, **asked for help again** and
  **Backup**;
- is marked as a test: `(web TEST)` in the thread name, an orange intake with a **🧪 TEST: not a real guest** field
  naming the member, and a **TEST** announcement. The intake keeps its title and footer, so it is still found again.

A pass is signed with a key that exists only in the running bot and lasts an hour, so a restart ends every pass. A
request with an expired or altered pass is refused with 400 before anything is written; reloading the page gets a
new pass. Tests still need `WEBCHAT_ENABLED=true` and `WEBCHAT_ORIGIN`, and follow pauses and bans like any guest
request. Apply `20261221120000_webchat_team_test` before starting the updated bot.

## Live updates

Authenticated `GET /api/v2/webchat/events` returns SSE state snapshots. Discord create/update/delete and thread
changes invalidate the existing display cache and trigger a coalesced snapshot for that thread only. Initial state
is sent on every connection, so reconnects do not depend on a durable event log. No additional transcript is stored.
Authentication, network bans, full pause and Gateway readiness are checked on every update and 15-second heartbeat,
and again after an asynchronous snapshot read. Closed/slow clients release their listeners and connection slots.
Limits are two streams per browser session and 200 in the process; ordinary API rate limits also apply to connects.
The one-process bot/API deployment owns these subscriptions; multiple workers would require shared notification
routing before scaling. Use `text/event-stream`, no transformation/cache, no proxy buffering and heartbeat flushing.

The browser uses EventSource, automatic reconnect, 5-second fallback polling and a 30-second maintenance resync while
streaming. Privacy deletion and session expiry close its stream. New helper intake cards and staff coordination
announcements explicitly say that posting in the support thread shares the reply with the guest's browser; staff
notes belong in the separate staff discussion thread. Existing intake markers remain readable for older tickets.

## Encryption and review checks

Checked December 10, 2026, read-only: the production PostgreSQL data bind mount is on a LUKS-mapped filesystem.
The production Duplicati job specifies AES encryption with a nonempty passphrase. This verifies current storage and
configuration, not restore success or the encryption of every historical copy. UAT PostgreSQL is bound to the root
ext4 filesystem with no guest-level encryption mapping; UAT backup encryption/coverage was not verified. Synthetic
data is appropriate for UAT until that storage gap is addressed. No disks were reformatted or production data moved.

The production application reports verified-bot status and approved Message Content and Guild Members intent flags.
Those flags do not expose the original submitted App Review use case or grant a separate webchat approval. No approval
record covering this relay was found in the accessible repository/email evidence. Obtain the original submission
and confirm material changes with Discord if external guest relaying was outside the approved purpose. The Discord
Developer Terms sections 5–6 and Developer Policy's sensitive-information restrictions still apply. A helper notice
and privacy disclosure explain sharing; they do not themselves establish Discord approval.
