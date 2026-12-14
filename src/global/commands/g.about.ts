/* eslint-disable @stylistic/max-len */
import { stripIndents } from 'common-tags';

export default class About {
  public static readonly name: string = 'TripSit';

  public static readonly url: string = 'https://tripsit.me/';

  public static readonly inviteUrl: string = 'https://discord.com/api/oauth2/authorize?client_id=957780726806380545&permissions=18432&scope=bot%20applications.commands';

  public static readonly discord: string = 'https://discord.gg/TripSit';

  public static readonly github: string = 'https://github.com/tripsit/tripbot';

  public static readonly botOwner: string = 'Moonbear';

  public static readonly learnUrl: string = 'https://learn.tripsit.me';

  public static readonly webchat: string = 'https://chat.tripsit.me';

  public static readonly botEmail: string = 'discord@tripsit.me';

  public static readonly privacyPolicyUrl: string = 'https://tripsit.me/tripbot/privacy';

  public static readonly contentEmail: string = 'content@tripsit.me';

  public static readonly patreon: string = 'https://www.patreon.com/TripSit';

  public static readonly kofi: string = 'https://ko-fi.com/tripsit';

  public static readonly spreadshop: string = 'https://tripsit.myspreadshop.com/';

  public static readonly spreadshirt: string = 'https://www.spreadshirt.com/shop/tripsit/';

  public static readonly tripsitSessionsDoc: string = 'https://docs.google.com/document/d/1Jy0VWTY2pj1EUS0uuoJQfK9LX0UjC-pyBYhAjBT67Ic/edit#heading=h.5n7ta7l8o6dk';

  public static readonly tripsitSessionsCourse: string = 'https://learn.tripsit.me/mod/lesson/view.php?id=24';

  public static readonly tripsitSessionsDesc:string = stripIndents`
    **What is a TripSit Session?**
    This is TripSit's help system, basically a support ticket system for people on substances!

    Full details on how to use this system can be found in our [guide document](${this.tripsitSessionsDoc}) and on our [learning portal](${this.tripsitSessionsCourse})!

    ** What does this to? **
    This will create a message in the Tripsit room with a button to create a new thread.
    When a user clicks this button they will be asked two vital questions for tripsitting, and then they submit the form.
    The Needshelp role will be assigned to the user and the bot will try to remove every other role the user has.
    This makes it so that people who need help are restricted to the Tripsit room and can't see any other channels.
    The bot will then create a new thread in the Tripsit room and ping the user, along with the Tripsitters and optionally Helpers.
    The user can then talk to the Tripsitters and Helpers in the thread.
    When the user is done with their session, they can click and the bot will reassign their roles.

    ** How do I set it up? **
    1. Create a room where you want a message posted and threads created (Tripsit)
    2. Create a room where people will talk about Tripsit encounters (Meta-tripsit)
    3. Create a role that will be assigned to users who need help (Needshelp)
    3a. Set up the permissions for this role so that it can only see the Tripsit room
    4. Create a role that will respond to new sessions (Tripsitter)
    5. (Optional) Create a secondary role that will respond to new sessions (Helper)
    6. Run the /setup tripsit command with each of the above channels and roles

    ** Troubleshooting **
    If you have any issues with this system, please contact Moonbear on the TripSit guild! 
    They're happy to give direct support to any problems you may have!`;

  public static readonly description: string = stripIndents`
    TripSit is an organization which helps to provide factual information about drugs and how to reduce the harms involved in using them.\
    If you have issues/questions, the best way to get in contact with TeamTripsit is via the official [TripSit discord](${this.discord}),\
    or you can use \`/feedback\` to send a message to Moonbear, TripSit's director.`;

  public static readonly botInfo: string = stripIndents`
    TripBot is the main bot on the TripSit Discord guild and handles a little bit of everything, from harm reduction to fun commands.\
    It currently has 93 commands and you can get info on each of them by using the drop down menu below.`;

  public static readonly inviteInfo: string = stripIndents`
    Want to add TripBot to your server? It's as easy as clicking the button below!

    More advanced features, like using Tripsitting threads, require the bot to have more permissions.\
    Generally the bot will let you know if it's missing permissions.`;

  public static readonly disclaimer: string = stripIndents`
    The information here should be used as guidelines only, and it is important to do your own research from multiple sources before ingesting a substance.\
    TripBot and TripSit are not medical professionals. If you are experiencing a medical emergency, please call 911 or your local emergency number.`;

  public static readonly support: string = stripIndents`
  We'll never charge for our services or hide information behind paywalls or annoying ads. Our mission is to help anyone who needs it, no strings attached.\
  But we can't pay for servers with good intentions alone, so your support means the world to us.

  There are a few awesome ways to contribute:
  1) First of all, TripSit is a completely free service run by volunteers, and we are always looking for more help.\
  If you wish to help out, feel free to join the [discord](${this.discord}), and become a valuable member of the community.\
  [Take the course](${this.learnUrl}) with a TripSit account that has your Discord connected to get started as a Helper.

  If you want to support us financially, there are a few ways to do so:
  2) [Patreon Subscription](${this.patreon})
    For as little as $1 a month, you can become a patron and keep supporting the good cause.
    After a long enough subscription, you'll be sent some sweet TripSit merch!
    Active patreon subscribers also get a special role in the discord, exclusive to them.
  3) [Ko-Fi Donation](${this.kofi})
    If Subscriptions aren't your style, you can give a one-time boost to our cause through Ko-Fi.
  4) No spare change? Boosting our server will also give you donor perks while your boost is active!

    What's in it for you? Well, we've got some fantastic benefits for our supporters:

    - **Announcement**: We'll tell the guild you've made a difference in #vip-lounge.
    - **Gold Lounge Access**: Gain entry to our exclusive donor space, #gold-lounge.
    - **Special Donor Colors**: Deck out your Discord persona with unique colors.
    - **Supporter Role (Patreon)**: Be shown at the top of the member list with a unique icon.
    - **/rpg Perks**: Server boosters and Patreon supporters earn 10% more TripTokens from \`/rpg\` bounties and get a discount in the \`/rpg\` market (10% for boosters, 20% for Premium Members).
    - More surprises are in the works! Your suggestions are welcome.
    
    Your donations directly fuel our server costs, ensuring TripSit keeps doing what we do best.

    With enough support, we can even expand and provide new services – who's up for a Minecraft server? 😎

    Thank you for being a part of our journey, and for helping make the world a safer place!`;

  public static readonly feedback:string = stripIndents`
      TripBot is an [open source](${this.github}) project and is a labor of love done by a few (2) volunteers.
      We're doing our best, but things can always be better, and we're always looking for new ideas and feedback.

      If you have an idea, a bug report, or just want to say thanks; use the button below to send a message to Moonbear, TripSit's director.

      Your feedback is important to us, we're not in this for the money, we're in this to help people, and we want the bot to be as good as it can be.

      If you have a feature request, please make sure to include as much detail as possible, including how you think it should work, and what it should do.
      
      If you have a bug report, please include as much detail as possible, including what you were doing when the bug happened, and what you expected to happen.
      
      If you just want to say thanks, we appreciate it! We love to hear that we're doing a good job, and it helps keep us motivated to keep working on the bot.
      
      If you're a developer, and you want to help out, the bot is open source, and we're always looking for new contributors. We're happy to help you get started!
      
      Moonbear is also available on the [TripSit discord](${this.discord}), and is happy to chat about anything bot related, or anything else you want to talk about.`;

  public static readonly credits:string = stripIndents`
      The bot is built using the [Discord.js library](https://discordjs.guide/)
      A majority of this code is original, and is available on [GitHub](${this.github})
      The data is sourced from the [TripSit and Psychonaut Wiki API combined](https://github.com/NoahSaso/merge-psychonautwiki-tripsit-data)
      The DXM calculator comes from [Tripsit](https://github.com/TripSit/DXM-Calculator)
      The Benzo calculator comes from [Tripsit](https://github.com/TripSit/Benzo-Calculator)
      The Ketamine calculator and pill_id code was inspired by [PsyBot](https://github.com/v0idp/PsyBot)
      The LSD calculator info was inspired from [this codepen](https://codepen.io/cyberoxide/pen/BaNarGd)
      The actual [research for the LSD calculator](https://www.reddit.com/r/LSD/comments/4dzh9s/lsd_tolerance_calculator_improved/)
      The bot itself is a spiritual successor to the original TripBot, which was written for IRC and is now defunct.
      `;

  public static readonly privacy:string = stripIndents`
      TripBot stores Discord identifiers and feature data outside Discord, including saved quotes, preferences, usage and moderation records. We do not sell your data.
      Messages, server display names and attachment links in designated bridged channels are shared with IRC only while the author has the IRC Bridge role. Opt in through Channels & Roles in Discord. Remove the role there to stop future relays, including queued messages. IRC participants may save copies; removing the role does not erase messages already received or saved.
      What TripBot reads and keeps: it reads messages in the TripSit server to run features such as levels, karma, counting and reminders, but does not save message content except what you deliberately save (quotes, Best Of copies, reminders you set, your own dose log). Birthdays are stored as month and day only, never a year. Dose logs and other health-related entries are private to you and are shown only in replies only you can see.
      Werewolf: while a game runs, TripBot stores each player's Discord ID, role, votes and any diary entries they write, and deletes them all when the game ends, along with the wolves' private thread. A player's diary is shown in the game channel if they die.
      Team rosters: when enabled by a server administrator, TripBot checks current server roles to update member mentions in the roster channel. It stores the linked message and role IDs, and does not keep a separate member list.
      TripSit session stats: when a team member sends the first reply to someone waiting in a TripSit session, TripBot records who replied and when. Leads and moderators can see how many sessions each team member answered first and their typical reply time. No message content is kept. This is cleared 90 days after the reply, or sooner when that team member deletes their data.
      Website sign-in: TripBot reads your linked Discord account's current TeamTripSit role in the TripSit server to direct team members to the website team area. Only a membership yes/no is returned to the signed-in browser; this check does not save a role history or share data with outside services.
      Guest webchat: replies and display names in a guest support thread are shown to that guest on TripSit's website. Staff discussion threads are excluded. Discord stores the conversation; TripBot stores a hashed browser session, chosen name, ticket references and delivery IDs, and briefly caches the latest messages in memory. Optional extra context is off by default. Only after enabling it does the website read or update a resettable count of opted-in requests and share the browser request number and local time in the intake. Disabling or resetting clears the local count and stops future saving and sharing. The saved local name and count have no automatic expiry; reset/delete them in webchat or clear browser storage. Already shared snapshots follow the conversation retention schedule. Abuse protection stores a keyed network hash with the session. Network bans by tripsitters or moderators store that pseudonymous hash, their ID, their reason and the time until manually removed, and are announced to moderators with the guest's chosen name and the reason; deleting a conversation does not remove a ban. Guests can inspect or delete their conversation from webchat; deleting it removes the support thread and the guest's name, while the staff discussion and the session's network record are kept for moderation until the ticket is removed. Support threads and guest metadata are deleted on the ticket retention schedule (six days in production). Images that volunteers post are shown to the guest through TripBot, which fetches them from Discord without storing them; guests can only send text. When volunteers ask for a guest's attention, TripBot stores the time with the session so the guest's page can alert them. A team member's test from the website's team page stores their Discord ID with the session. Never put staff-only notes in the guest support thread.
      Retention: accounts not seen for 6 months (and not banned) are purged automatically, and moderation records are pruned after 2 years unless they concern a currently banned user. Moderator threads are deleted after 90 days without activity unless the user has a ban or timeout in force.
      Outside services: lookup commands (for example dictionary, Urban Dictionary, Wikipedia, song, location and game-price searches) send what you type into that command to the matching service, never your Discord identity. When you click the button to become a helper or view your own /learn profile, TripBot uses your Discord ID to find your TripSit account and the TripSit Learn account that belongs to it, checks which courses you completed, and stores your TripSit Learn username. /learn unlink removes it until you do either again.
      Error reports: when TripBot hits an unexpected error, a redacted technical error trace (IDs, emails and tokens removed, never message content) may be posted as an issue on TripBot's public GitHub repository so it can be fixed. A coding assistant may read that issue to propose a fix.
      Direct messages: TripBot only sends a DM as a direct result of something you did (a report you filed, an application, a reminder you set, a course you completed and linked, or a moderation notice), and each says why you received it. We do not send promotional DMs or contact you outside Discord.
      TripBot has no AI features. RPG flair is reviewed locally with a keyword filter. Nothing you write is sent to an AI provider, and message content is never used to train AI models.
      Team mediation (/team mediation, TripSit team members only): TripBot stores the request, every submitted version of each participant's statement, evidence (written statements, message links, and descriptions of uploaded files), the mediator's summaries, overview, records and resolution proposals, each participant's answers, private mediator notes, and a log of case actions, with the Discord IDs of the people involved. A participant's statement and evidence are visible only to them and the case's mediators, in private Discord channels; the shared mediation channel is visible to every participant and the mediators. Uploaded files are posted into the participant's private channel and kept there as Discord messages. Message links are stored but never opened by TripBot. Discord server administrators can technically see every channel. Someone named in a request is not told, and it is not listed in their /privacy get, until a mediator invites them. TripBot does not analyze, score or moderate what is written in mediation, sends none of it to outside services or AI, and sends no DMs about it. One year after a case closes, its content and channels are deleted; the case number, dates, outcome and the log of actions (without content) are kept.
      Use /privacy get to inspect stored data and /privacy delete to remove TripBot profile and feature data, support ticket and moderator discussion threads, appeals, moderation history, saved Best Of copies, your own team mediation statements, evidence, answers and private mediation channels, and messages containing your Discord ID in TripBot's bot and moderation log channels. It also removes the IRC Bridge role to stop future sharing. Your moderator identity and notes on other users' moderation records are anonymized. No Discord-account ban records about you are kept: deleting your data also deletes the timer for a temporary Discord ban, so that ban stays in place until a moderator lifts it. The command does not change Discord-managed bans or delete ordinary Discord messages, copies already shared with IRC, or data retained in service logs and backups. Contact ${this.botEmail} about privacy questions.`;

  public static readonly applicationsDesc = stripIndents`
    **What is an Application system?**
    This is an application system to allow people to apply for roles in your guild!

    ** What does this to? **
    This will create a message in the room you run this command with a button.
    When a user clicks this button they will be asked two questions:
    1. Why do you want to help out?
    2. What skills can you bring to the team?
    The user submits this forum and a new thread is created in a separate channel for the team to discuss the application.
    The thread is created in a separate room so that people cannot accidentally @ the user and add them to the thread.
    There is a 24 hour cool down before an application can be accepted or rejected, to give everyone a chance to discuss the application.
    There are a list of pre-defined responses that can be used to reject the application, if desired, but a custom response is usually better.

    ** How do I set it up? **
    1. Create a room where you want a message posted (Apply-Here)
    2. Create a room where people will talk about applications (Applications)
    3. Create a role that people can apply for (Tripsitter)
    4. Create a role that will review applications (Moderator)
    5. Run the /setup applications command with each of the above channels and roles

    ** Troubleshooting **
    If you have any issues with this system, please contact Moonbear on the TripSit guild! 
    They're happy to give direct support to any problems you may have!`;

  public static readonly techhelpDesc = stripIndents`
    **What is a TechHelp system?**
    This is a system to allow people to ask for help with technical issues in your guild!
    This can be mod requests or whatever, it doesn't need to be technology related!

    ** What does this to? **
    This is a lot like the Tripsit Sessions system, with some changes:
    1. The user is not restricted to a single room/thread.
    2. There is no meta-channel for discussion, we assume you already have a #moderator room for that.
    3. There is no "im good button" because the bot does not remove roles, but there is a "issue resolved" button.

    ** How do I set it up? **
    1. Create a room where you want a message posted (TechHelp)
    2. Create a role that will respond to new sessions (Moderator)
    3. Run the /setup techhelp command with each of the above channels and roles

    ** Troubleshooting **
    If you have any issues with this system, please contact Moonbear on the TripSit guild!
    They're happy to give direct support to any problems you may have!`;

  public static readonly ticketboothDesc = stripIndents`
    **What is a Ticketbooth system?**
    This sets up a 'front desk' type channel where users must read and click a button in order to see the rest of the guild.
    This is useful for guilds that want to restrict access to the rest of the guild until a user has read the rules.

    ** What does this to? **
    This will create a message in the room you run this command with a button.
    When a user clicks this button they will be given a role.

    ** How do I set it up? **
    1. Create a room where you want a message posted (Ticketbooth)
    2. Create a role that will be assigned to users who click the button (Verified)
    3. Setup permissions:
    3a. Make sure that Everyone can see the Ticketbooth room, but not the rest of the guild.
    3b. Make sure that Verified users can see the rest of the guild, but not the Ticketbooth room.
    3. Run the /setup ticketbooth command with each of the above channels and roles

    ** Troubleshooting **
    If you have any issues with this system, please contact Moonbear on the TripSit guild!
    They're happy to give direct support to any problems you may have!`;

  public static readonly levelingCalculator = 'https://hipperooni.github.io/TripSit-Level-Calculator/';

  public static readonly experienceDesc = stripIndents`
    You gain 15-25 experience when you send a message in chat, once per minute, or in other words: \
    If you send 10 messages in 30 seconds, you will only get 15-25 experience.

    Voice experience is calculated the same way, except you must satisfy the following conditions:
    1. Are not a bot
    2. Are in a voice channel
    4. Have not been awarded voice exp in the last 5 minutes
    5. Are not AFK
    6. Are not deafened
    7. Are not muted
    9. Are not in a stage channel
    10. Do not have the NeedsHelp role
    10. With another human in the channel that also meets these conditions

    This prevents people from idling and generating experience, we want to reward people for being active and participating in the community.

    You can use the \`/levels\` command to see your experience breakdown, which is categorized by where you chat:
    * Total - The sum of all experience gained. In most contexts this is your "level".
    * General - Experience gained from sending messages in most channels. If it's not one of the below categories, it's general. 
    * TripSitter - Harm Reduction category rooms, helping out when people need it.
    * Developer - Development category rooms, talking about development or ideas.
    * Team - Team category rooms, talking about team stuff.
    
    Each of those categories can track text and also voice experience.
    
    Levels are not used for anything vital, but as you level up you may gain access to new commands or features.
    * Every 10 levels, you gain a new level role with it's own icon
    * Level 10 grants camera and stream permissions in VC
    * Level 20 grants access to a more private lounge channel

    Curious how long it will take to reach X level? Try out the [leveling calculator](${this.levelingCalculator})`;
}
