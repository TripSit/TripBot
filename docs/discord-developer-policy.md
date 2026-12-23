# Discord Developer Policy: TripBot compliance guide

Official source (always authoritative, and it changes): the Discord Developer Policy (version effective July 8, 2024,
published in the Discord developer support center at <https://support-dev.discord.com>) and the
[Developer Terms of Service](https://dis.gd/discord-developer-terms-of-service). This file is a working summary for
contributors and AI agents. Re-read the official text when making a change that touches Discord data, DMs, third-party
services, or user profiling, and update this file if the policy changes.

## The rules, and what they mean for TripBot

### Protect Discord users
1. **Do not modify a user's account without explicit permission.** Role changes must follow a clear user action (a
   button or command) or a moderator decision, never a hidden automatic one.
2. **Do not start processes on a user's or server's behalf without permission.** Anything a command enables must be
   clearly labeled and describe what it does.
3. **Do not bypass Discord privacy, safety or security features.** Respect users who block the bot or remove it from a
   space; leave guilds the bot is banned from.
4. **Never collect passwords, tokens or login credentials.** No command, modal or DM may ask for them.
5. **Do not DM users without permission.** DMs must be tied to something the user did (a report, an application, a
   reminder they set) and say why they were sent. No unsolicited or promotional DMs.
6. **No advertising or marketing.** Messages must relate to what the bot does.
7. **Do not contact users outside Discord** using API Data (including email addresses obtained through the bot).

### Respect platform rules
8. No dangerous or illegal activity (physical safety risks, scams, illegal gambling). Harm-reduction content must be
   conservative, factual and from the project's established sources.
9. Do not direct the app at people under 13, and keep the app's age rating accurate. Unless the app is age-restricted it
   must be appropriate for under-18 users.
10. Do not enable violations of the Discord Community Guidelines (harassment, illegal media, adult content without
    labels).
11. No violent or violent-extremist content, including in Developer Portal fields.
12. Do not impersonate other apps, Discord staff or Discord services.
13. No fake engagement: no membership inflation and no automated messages whose purpose is to keep a server looking
    active.
14. Do not evade a Discord enforcement action by recreating a removed app.
15. **Provide a way to report issues** (`/report`, the report context menus, `/feedback`), review reports, and be
    reachable for support.

### Handle data with care
16. **Use API Data only to provide the app's stated functionality.** Aggregated or de-identified data may be used to
    improve the app.
17. **No profiling** of users, their identities or their relationships with other users, and no eligibility decisions
    (benefits, employment, housing, insurance). Do not score or rank users using their other-server memberships or
    bans. Do not take in data about under-13s, protected health information, financial information or other sensitive
    data, or send it to Discord, except as Discord's terms allow.
18. **Do not disclose API Data to data brokers, ad networks or monetization services.**
19. **Do not sell, license or commercialize API Data** or Discord's services.
20. **Do not re-identify or de-anonymize** API Data.
21. **Do not mine or scrape** Discord data.
22. **Do not use message content to train machine-learning or AI models** (including LLMs) without Discord's express
    permission.
23. Notify Discord and affected users of any unauthorized access to API Data (Developer Terms, section 5).

### Monetization and limits
24. Paid features must use Discord's Premium Apps where Discord supports them, at prices no higher than elsewhere.
    In-game tokens that cannot be bought for money are not paid features.
25. Do not circumvent API rate limits. Obtain Discord's written consent to exceed them.

## Pre-change checklist

Run through this whenever a change touches any of the following. If an answer is "no" or "unsure", stop and ask.

- **Message content, member lists, presence, invites, bans:** is it needed for a feature users can see? Is it stored,
  logged, or sent anywhere? Is it covered by `/privacy get` and `/privacy delete` and the retention purge?
- **A third-party service (AI provider, moderation API, analytics, webhook):** is it named in `/privacy`
  (`src/global/commands/g.about.ts`) and the README, and is any Discord message content going to it? Message content
  must not go to an undisclosed processor, and must never be used for model training. Restoring AI features is tracked
  in TripSit/TripBot#1577 and is blocked on a terms and privacy policy update.
- **A DM:** is it a direct result of a user action, does it say why it was sent, and is it free of marketing?
- **Role, nickname, timeout or other account changes:** is it triggered by a user's explicit action or by a moderator?
- **Scores, rankings or flags about users:** does it use only data from this server or the user's own account? It must
  not draw on their activity or bans in other servers.
- **Sensitive data (drug-dose logs, health, moderation notes):** is the reply ephemeral, and is the data kept out of
  DMs, logs and public channels?
- **New command or event:** are the intents and contexts the minimum needed, and is the `ephemeral` option present and
  defaulting to true as AGENTS.md requires?
- **Credentials:** does anything ask a user for a password, token or login?
- **Age:** does the change collect data that could identify someone as under 13, or content unsuitable for under-18
  users in non-age-restricted spaces?

## Automatic error reports

In production, `src/global/utils/errorIssue.ts` files a GitHub issue (label `bot-error`) for unexpected errors, and
`.github/workflows/AutoFixErrors.yml` (enabled unless the `AUTOFIX_ENABLED` repository variable is `false`) lets Claude propose
a fix PR. The issue holds only a redacted stack trace and the command name: snowflake IDs, emails, tokens and home paths
are stripped, and message content or command options are never included. The `/privacy` text names this. If a change
puts anything else into the issue body, re-run the checklist above.

The autofix workflow authenticates with Anthropic Workload Identity Federation. Configure the repository Actions
variables `ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_ORGANIZATION_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`, and
`ANTHROPIC_WORKSPACE_ID` with the corresponding values from the Claude Console. Restrict the federation rule to this
repository and the workflow's trusted execution context. No Claude token secret is required.

## Team mediation

`/team mediation` (see [mediation.md](mediation.md)) stores team members' statements, evidence and mediation records.
It was checked against the list above:

- **Content:** what participants write is stored only to run the case, is shown only to the people in it and their
  mediators, is in `/privacy get` and `/privacy delete`, and is deleted with its channels after the configured
  retention. Nothing is logged; alerts to the mediators' and leadership channels carry no names or content.
- **Third parties:** none. No AI, analysis or classification. Message links are stored, never fetched; uploaded files
  are only re-posted from Discord's own file servers into the participant's private channel.
- **DMs:** none. Notices go to the case's private channels.
- **Roles and accounts:** none are changed. Access is per-channel permission overwrites.
- **Scores or flags:** none. Outcomes are recorded by a mediator and are not findings of misconduct; nothing uses
  activity or bans from other servers.
- **Sensitive data:** every command reply is private, and the subcommands deliberately have no `ephemeral` option.
- **Intents:** no new intent; members are looked up by ID.

Someone named in a request is not told, and it is not in their `/privacy get`, until a mediator invites them, so a
request stays confidential while it is reviewed. `/privacy delete` still removes them from it.

## Developer Portal items (outside the code)

Keep these in sync whenever the bot's behavior changes; a code change cannot verify them:

- Privileged intents (Message Content, Server Members, Presence) each have an accurate justification.
- The app's terms of service and privacy policy links point at text that matches `/privacy`.
- The app profile has an accurate description and age rating.
- Users have a documented way to contact the team (`discord@tripsit.me`, `/feedback`, `/report`).

## Guest webchat browser context

The website reads or updates a clearable local request count only after the guest enables optional extra context,
without a persistent browser identifier. Only opted-in requests count. Disabling or resetting clears the counter
and stops future saving/sharing. Sharing the request number and local UTC offset is off by default.
These first-party, browser-reported snapshots are not
verified user history, are not used to score users or decide access, and stay only in the private support intake.
They are included in guest privacy access and removed with the conversation on deletion or scheduled retention.
No other-server data, geolocation service, or third-party analytics is used for this context.

## Guest webchat abuse protection

The first-party website network address is used only for security and abuse prevention. TripBot stores a guild-scoped
keyed network hash (IPv4 address or IPv6 /64), not raw IPs in its moderation database. Session bindings expire with
normal guest cleanup, including after a guest deletes their conversation, so a ban stays possible until then; active bans retain only the hash, the Discord ID of the tripsitter or moderator
who banned, their written reason, and creation time until unbanned. Each ban is also announced to moderators in the
moderators' room and the mod log, with the guest's chosen name, the reason and the ban ID (never the network hash).
These are pseudonymous moderation records, not anonymous data. Conversation deletion does not lift an active ban;
this exception is disclosed in webchat, `/privacy`, the website privacy policy and README. Cookie-owned access and
deletion remain available during a network ban or pause. The privacy response reports whether a network is recorded
and banned, without exposing the reusable key or moderator identity. Contact requests can also use the published
privacy/support email. Bans do not use Discord account profiling, other-server data, browser fingerprints or the
clearable request counter. No new processor, Discord intent, or Developer Portal privilege is needed.

## Guest webchat attention requests

A support thread's **Get their attention** button stores only the time it was pressed, with the guest's session,
and it is deleted with the session. The guest's page then plays a sound made in the browser and flashes its tab.
No notification or other service is involved. The time is included in guest privacy access.

## Guest webchat team tests

Team members can try webchat from the website's `/team/webchat` page. TripBot checks their current TeamTripSit role
and gives the page a pass that lasts an hour; the pass itself is not stored. A request sent with it stores the team
member's Discord ID with that webchat session, and it is deleted with the session. The support thread and the team's
announcement say it is a test and who sent it, and only Tripsitters are alerted. No other service is involved.

## Guest webchat pictures

Images and GIFs that volunteers post in a guest's support thread are shown in that guest's webchat. TripBot fetches
each one from Discord's CDN or media proxy when the guest's browser asks for it, and passes it on without storing
it; the guest's browser never connects to Discord. Guests can only send text.

## Team rosters

An administrator can link a roster in a server text channel. TripBot fetches current server members and their roles
to update mentions in that channel after relevant role changes or departures. It stores the guild, channel, message
and role IDs for the link, and does not store a separate member list. The bot suppresses notifications when editing
the roster. No DMs or third-party services are involved. The existing Server Members intent is required.

## Werewolf

Players join a lobby by pressing a button in the channel where `/werewolf` was used. While a game runs, TripBot stores each
player's Discord ID, secret role, votes, night actions and any diary entries they choose to write. A diary is shown in
the game channel if its writer dies, as the bot tells them when they write one. The whole game is deleted when it ends, including a
game called off after three rounds without a death, and `/privacy delete` removes a player's records from a game in
progress. The wolves talk in a private thread under the game channel, which the bot deletes, with its messages, when
the game ends. Only someone with Manage Channels can start a game, because it changes that channel's `@everyone` send
permission. Moderators with Manage Threads can still see the wolves' thread. No DMs or third-party services are involved, and roles are shown only in
ephemeral replies.

## Website team access

Website sign-in: TripBot reads your linked Discord account's current TeamTripSit role in the TripSit server to direct team members to the website team area. Only a membership yes/no is returned to the signed-in browser; this check does not save a role history or share data with outside services.

## First-responder stats

When a team member sends the first reply in a TripSit wait, TripBot stores their user ID and the reply time on the
ticket. Only timestamps and that ID are read; message content is not stored. `/tripsit_stats helpers` shows the counts
and median reply times to leads and moderators only, ephemeral by default, and never publicly ranks volunteers. The
attribution is cleared 90 days after the reply (`pruneFirstResponders`), set to null on `/privacy delete` and the
inactive-account purge, and counted in `/privacy get`. It uses only data from the TripSit server. No DMs, third-party
services or new intents are involved.

## TripSit Learn course check

When a member clicks the helper button or views their own `/learn profile`, TripBot looks up the TripSit (Keycloak) account linked to their Discord ID and
the TripSit Learn (Moodle) account that belongs to it, to see which courses they completed. Both are TripSit's own
services, and Discord IDs are only sent to Keycloak, which already holds them from the member's own sign-in. Only the
TripSit Learn username is stored, on the member's TripBot record, and `/learn unlink` removes it until they do either again.
The lookup runs only for the member who asked, never for other members or in the background.

## Website moderation log

Moderators can read TripBot's existing moderation records on the website's `/team/moderation` page. TripBot checks their
current Moderator role on every request and returns records for the TripSit server only: the action, the member, who
took it, the internal note, the message sent to the member, and its dates. These are the records moderators already
see in Discord. Nothing new is collected, the website stores none of it, and no outside service is involved.
