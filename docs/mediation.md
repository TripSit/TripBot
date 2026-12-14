# Team mediation

Team mediation is a private, structured and human-led way for TripSit team members to work through an
interpersonal issue. TripBot only provides the workflow: private spaces, forms, records, notifications and reports.
Mediators run every case. TripBot has no AI in this feature and never analyzes, scores, classifies or moderates what
people write, and an outcome is never a finding of misconduct or a disciplinary action.

## Commands

All of these live under `/team mediation`, which is registered only in the TripSit guild (`contexts: [0]`) like the
rest of `/team`. Only TripSit team members (the roles in `TEAM_ROLES`) can use them.

| Subcommand | Who | What it does |
| --- | --- | --- |
| `start` | Team members | Opens your private intake channel with your draft request, creating the draft if you have none. |
| `status` | Team members | Your own cases: status, outcome and links to your channels. |
| `manage` | Mediators | The case dashboard grouped by status, or one case with `case:<number>`. Filters: `status`, `mediator`, `participant`, `outcome`, `since` (YYYY-MM-DD). Paged ten cases at a time. |
| `panel` | Mediators | Posts the "I have a team issue" panel in the current channel. |

Every reply is visible only to the person who ran the command. Unlike the other `/team` subcommands these have no
`ephemeral` option: they show case details, so they must never be shown to a channel. Command registration updates
automatically on the next bot start.

## Configuration

Set in `.env` (see `.env.example`); no Discord ID is hard-coded.

| Variable | Meaning |
| --- | --- |
| `MEDIATION_PRIMARY_MEDIATOR_ID` | The primary mediator. Receives new requests and coordinates every case they are not involved in. |
| `MEDIATION_MEDIATOR_IDS` | Comma-separated Discord IDs of other authorized mediators. |
| `MEDIATION_CATEGORY_ID` | Category the mediation channels are created in. |
| `MEDIATION_CHANNEL_ID` | Mediators' alert channel. Alerts here carry a case number and what it needs, never names or content. |
| `MEDIATION_LEADERSHIP_CHANNEL_ID` | Channel told (without content) when a case is redirected to leadership review. |
| `MEDIATION_RETENTION_DAYS` | Days after closing before a case's content and channels are deleted. Default 365; `0` keeps everything. If you change it, update the `/privacy` text in `src/global/commands/g.about.ts` and the website. |

With no mediator configured, `start` refuses politely instead of opening a request nobody can review.

### Discord permissions

TripBot sets explicit permission overwrites on every mediation channel, so it needs these in the mediation category:
View Channel, Manage Channels, Manage Roles (Manage Permissions), Send Messages, Send Messages in Threads, Create Public
Threads, Create Private Threads, Embed Links, Attach Files, Add Reactions, Read Message History and Manage Messages (to
pin). Discord only lets a bot allow or deny permissions it has itself, which is why the thread permissions are listed:
TripBot denies them to participants so a conversation cannot move somewhere the overwrites do not describe. No new
gateway intent is used; members are looked up by ID.

Make the category private (deny View Channel to @everyone). Each channel's own overwrites are what grant access, and
they are recomputed from the database, so do not edit them by hand: the hourly check puts them back.

**Discord server administrators can see every channel.** Discord does not allow hiding a channel from them, and the
intake and invitation messages say so.

## How a case works

```text
DRAFT ─submit─▶ AWAITING_MEDIATOR_REVIEW ─approve─▶ AWAITING_RESPONDENT ─all answered─▶ READY_FOR_MEDIATION
   │                │  ▲                                    │                                │
   │       request info  resubmit                           │                     start shared mediation
   │                ▼  │                                    │                                ▼
   │      AWAITING_REPORTER_INFORMATION                     │          IN_MEDIATION ◀─▶ PAUSED (restores the status
   │                                                        │               │             it paused from)
   │                                                        │      draft resolution
   │                                                        │               ▼
   │                                                        │   PROPOSING_RESOLUTION ─publish─▶ AWAITING_RESOLUTION_RESPONSES
   ▼                                                        ▼
 CLOSED ◀──────────── any open status (end case, decline, withdraw) ─────────── ESCALATED (leadership review)
```

`TRANSITIONS` in `src/global/commands/g.mediation.ts` is the single list of allowed changes. Every change goes through
`transition()`: a compare-and-set on the status the case had when it was read, with its audit event written in the
same transaction. A double click, a stale button or two mediators acting at once change nothing the second time. The
outcome is stored separately from the status: Resolved, Partially resolved, Unresolved, Withdrawn, Declined or
Escalated, with an optional reason kept for mediators.

1. **Request.** A team member presses **I have a team issue** (or runs `start`). TripBot creates a private intake
   channel, `mediation-0042-p1`, that only they and TripBot can see. They name who is involved (up to five team
   members), describe what happened, how it affected them and what a good resolution would look like, and may add
   evidence. Their draft is saved as they go; nobody is notified.
2. **Submit.** **Ready to start mediation** confirms the statement, assigns the primary mediator (or the first
   uninvolved mediator), adds them to the intake channel, and alerts the mediators' channel.
3. **Mediator review.** From **Mediator controls** the mediator reads the submission and evidence, keeps private notes,
   and can approve, ask the reporter for more information, assign or reassign mediators, redirect to leadership review
   or decline. Someone involved in the dispute can never manage the case, even if they are the primary mediator.
4. **Invitation summary.** The mediator writes what will be shared with the people named and shows it to the reporter,
   who answers **This is accurate** or **Request a change**.
5. **Invitations.** **Send invitations** creates a private channel for each person named, with the invitation text from
   the specification, and only then lets them in and pings them. They can review the concerns, accept, ask for
   clarification or decline. Declining is recorded as a decision, never as an admission.
6. **Respondent statement.** After accepting, a respondent writes their perspective, corrections, context, their own
   concerns and the resolution they would like, adds evidence, reviews it and submits. The reporter never sees this
   channel. When everyone has answered, the case is ready for mediation.
7. **Shared overview.** The mediator writes the overview (background, agreed facts, disputed claims, concerns, desired
   outcomes, questions, common ground) and shares it with each participant privately; they confirm it or ask for a
   correction.
8. **Shared mediation.** **Start shared mediation** creates `mediation-0042` for the participants and mediators only,
   posts the welcome text, the Team Agreement and Terms reference and the participant controls. TripBot does not read
   or moderate this channel.
9. **During mediation.** Mediators post questions, request a response from someone, pause and resume (participants can
   read but not write while paused), and record agreed facts, disputed claims, resolved and unresolved concerns and
   proposed commitments, which they can edit, reorder and remove. Records that need acknowledging get a button for the
   people concerned; a commitment is only a proposal until the responsible participant acknowledges it. Participants
   can view the overview and proposed agreements, add evidence, ask to talk privately, ask for a break (this tells the
   mediator, it does not pause anything), say they are ready to discuss a resolution, or withdraw.
10. **Resolution.** The mediator's resolution form starts from the records. Publishing it posts a numbered version and
    shows what changed since the previous one. Each participant agrees, asks for changes (with a note to the mediator)
    or disagrees, for that exact version; a new version needs new answers, and answers can change until the case closes.
11. **Closing.** The mediator ends the case with an outcome. **Resolved** requires every participant to have agreed to
    the current published version; **Partially resolved** requires at least one fully acknowledged record. Closing
    finalizes that version, makes every channel read-only, posts the deterministic case report in the shared channel
    and tells each participant in their own channel.
12. **Follow-up.** If the mediator set a follow-up date, TripBot pings them that day in the mediators' channel. The
    reminder links to the controls, which show the commitments and record **Commitments fulfilled**, **Additional
    discussion needed**, **Reschedule follow-up** or **No further action**. TripBot does not monitor anyone.

The case report contains only what every participant could already see: people, dates, the overview, acknowledged and
open records, the resolution and each person's answer. Private statements, evidence and notes are never in it.

## Data

| Table | Holds |
| --- | --- |
| `mediation_cases` | Case number, guild, status, outcome and reason, reporter, mediators, shared channel, timestamps. `draft_key` (unique) allows one draft per person. |
| `mediation_participants` | Each person's role, participation status, private channel and pinned control message. |
| `mediation_statements` | Every version of each participant's statement; `confirmed_at` marks a submitted version. |
| `mediation_evidence` | Written statements, message links and uploaded files, attributed to their participant. Removing evidence after submission hides it but keeps it on record. |
| `mediation_documents` / `mediation_responses` | Versioned invitation summaries, overviews and resolutions, and each participant's answer to a specific version. |
| `mediation_items` / `mediation_item_acks` | Shared records and their acknowledgments. Editing a record clears its acknowledgments. |
| `mediation_notes` | Private mediator notes. |
| `mediation_events` | The audit log: who did what and when, with status changes. Never content. |
| `mediation_follow_ups` | Follow-up dates and how they went. |

Migration: `src/prisma/tripbot/migrations/20261222210000_team_mediation` (purely additive).

## Security and privacy

- **Authorization on the server.** Every button, menu and form custom id is `med~<action>~<case id>~...`. Each click
  reloads the case and checks that the person is a participant of it (a named person only once invited) or manages it
  as a mediator, in the server the case belongs to. A forged or copied custom id gets "could not be found", the same
  answer as for a case that does not exist. Hidden or disabled buttons are never relied on.
- **Who sees what.** A private intake channel: its participant, plus the case's mediators (for a reporter, only after
  submitting). The shared channel: participants who submitted a statement, and the mediators. Someone who withdrew
  during shared mediation keeps read access to what was said while they took part.
- **Confidential until invited.** A person named in a request is not told, cannot open the case and does not see it in
  `/privacy get` until a mediator invites them. `/privacy delete` still removes them from it.
- **No content leaves.** Nothing goes to an outside service or AI. No DMs are sent: notices go to the case's own
  channels, and the mediators' and leadership channels only get content-free alerts. Logs contain error names and
  codes only, never case content.
- **Links and files.** Message links must point at a message in this server and are stored, never fetched. Uploaded
  files must be images, PDFs or plain text of at most 10 MB, must come from Discord's own file servers
  (`cdn.discordapp.com`, `media.discordapp.net`), and are re-posted into the participant's private channel, so they
  stay access-controlled. TripBot fetches no other address.
- **Retention.** An hourly job deletes the channels and content (statements, evidence, records, documents, answers,
  notes, follow-ups) of cases closed longer than `MEDIATION_RETENTION_DAYS` ago. Channels are deleted first; if that
  fails, nothing is purged and it is retried. The case row and audit log stay, without content.
- **`/privacy`.** `get` counts a person's cases and submissions. `delete` deletes their statements, evidence, answers,
  acknowledgments, notes they wrote, and their private mediation channels, and removes their Discord ID everywhere
  else in mediation. Records mediators wrote for everyone stay, so the other participants' history is intact.

## Reliability

- No collectors: every control is routed by its custom id (`buttonClick`, `selectMenu`, and the `med~` modal route in
  `interactionCreate`), so everything keeps working across restarts.
- The hourly job re-applies channel access from the database for open cases and those closed in the last week, so a
  failed Discord call, a restart or a manual edit is corrected. It also tells mediators (once) when a participant has
  left the server.
- A deleted private channel or control message is recreated the next time it is needed. A channel that cannot be
  fetched for any reason other than "unknown channel" is treated as an error, never as deleted, so a network error
  cannot create a second channel.
- A case only moves on after what it depends on succeeded: shared mediation starts only once its channel exists, and an
  invitation counts as sent only once it was posted. When access cannot be updated, the person is told and the hourly
  job retries. A follow-up reminder is marked as sent only once it was delivered.
- Channel creation is recorded with a compare-and-set; a duplicate from a concurrent click is deleted.

## Known limitations

- There is no application-level encryption: case content is protected by the database's access controls and by
  Discord's channel permissions. Discord server administrators can see every mediation channel.
- Evidence files are kept as Discord messages in private channels, not in TripBot's database. Mediators open message
  links themselves; TripBot never fetches them.
- Discord's user picker lists every member; TripBot then refuses anyone who is not a current team member.
- Lists in menus show at most 25 entries (mediators, evidence items to remove, records), and forms hold at most five
  fields, so the overview and resolution each have two forms.
- A message in the shared channel that someone wrote stays theirs: `/privacy delete` does not remove it (Discord
  users can delete their own messages); it goes when the case's channels are deleted at the end of retention.
- If every configured mediator is involved in a case, it waits unassigned and leadership is alerted; add an
  uninvolved mediator to the configuration to take it.

## Walkthrough

A complete case, from the request to the follow-up, with Alex (reporter), Blake (respondent) and Morgan (primary
mediator):

1. Alex presses **I have a team issue** in the panel channel. `mediation-0001-p1` appears, visible to Alex alone, with
   the welcome text and the pinned request form.
2. Alex picks Blake in **Who is involved**, fills in **Edit description**, **Edit impact** and **Edit desired
   resolution**, adds a message link under **Manage evidence**, and presses **Ready to start mediation**, then
   **Yes, submit**. Morgan is added to the channel and pinged there, and the mediators' channel gets a content-free
   alert that case #0001 is waiting for review.
3. Morgan opens **Mediator controls**, reads **View submissions** and **View evidence**, adds a private note, and presses
   **Approve mediation**.
4. Morgan presses **Write invitation summary**, writes the concerns to share, then **Show summary to reporter**. Alex
   presses **This is accurate**.
5. Morgan presses **Send invitations**. `mediation-0001-p2` is created for Blake and Morgan, the invitation is pinned,
   and Blake is pinged. Blake presses **Review concerns**, then **Accept mediation**, writes a statement and submits it.
   The case is now ready for mediation.
6. Morgan writes the overview with **Edit overview (1/2)** and **(2/2)**, presses **Share overview for review**, and
   both participants confirm it in their own channels.
7. Morgan presses **Start shared mediation**. `mediation-0001` is created for Alex, Blake and Morgan with the welcome
   text and the participant controls.
8. They talk. Morgan records an agreed fact (both acknowledge it) and a proposed commitment for Blake (Blake
   acknowledges it), and posts a question. Blake asks for a break; Morgan pauses, then resumes.
9. Morgan presses **Propose resolution (1/2)**, edits the text built from the records, sets a follow-up date in
   **Resolution (2/2)** and presses **Publish resolution**. Alex asks for a change; Morgan edits it and publishes
   version 2, which shows what changed. Both press **I agree to this resolution**.
10. Morgan presses **End mediation** and chooses **Resolved**. The case closes, the channels become read-only, the
    report is posted in `mediation-0001`, and each participant is told in their own channel.
11. On the follow-up date Morgan is pinged in the mediators' channel, opens the controls, reviews the commitments and
    presses **Commitments fulfilled**.
12. A year after closing, the hourly job deletes the three channels and the case content; case #0001's number, dates,
    outcome and audit log remain.
