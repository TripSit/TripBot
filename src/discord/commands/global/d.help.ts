/* eslint-disable @stylistic/max-len */
import {
  ButtonBuilder,
  ButtonStyle,
  ChatInputCommandInteraction,
  Colors,
  ContainerBuilder,
  MessageFlags,
  SeparatorSpacingSize,
  SlashCommandBuilder,
  StringSelectMenuBuilder,
  StringSelectMenuInteraction,
  StringSelectMenuOptionBuilder,
} from 'discord.js';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { CommandMention, commandMentions } from '../../utils/commandMentions';
import tripsit from '../../../global/commands/g.about';

const F = f(__filename);

export const HELP_MENU_ID = 'helpSelectMenu';

// One line of a help page: slash commands written as "name" or "name subcommand", and right-click menu commands by name
export type HelpEntry = {
  commands: string[];
  menus?: string[];
  text: string;
};

export type HelpPage = {
  // Also the select menu value; the old values are kept so menus on existing /help messages still work
  id: string;
  label: string;
  emoji: string;
  description: string;
  title: string;
  color: number;
  intro?: (mention: CommandMention) => string;
  groups?: { heading: string; entries: HelpEntry[] }[];
  outro?: (mention: CommandMention) => string;
  buttons?: () => ButtonBuilder[];
};

const linkButton = (label: string, emoji: string, url: string) => new ButtonBuilder()
  .setLabel(label)
  .setEmoji(emoji)
  .setStyle(ButtonStyle.Link)
  .setURL(url);

export const HELP_PAGES: HelpPage[] = [
  {
    id: 'Start',
    label: 'Start',
    emoji: '🏠',
    description: 'Return to the main menu.',
    title: 'Welcome to TripSit\'s TripBot',
    color: Colors.Blue,
    intro: mention => [
      '### 🆘 Need help right now?',
      'If you or someone with you is in danger, call your local emergency number.',
      `${mention('hr crisis')} lists crisis resources, ${mention('ems')} finds emergency numbers by country, and you can talk to a tripsitter in the [TripSit Discord](${tripsit.discord}) or from your browser at ${tripsit.webchat}.`,
      '',
      '### About TripSit',
      tripsit.description,
      '',
      '### About TripBot',
      'TripBot is the main bot on the TripSit Discord and handles a little bit of everything, from harm reduction to fun commands. Pick a page from the menu below to see what it can do.',
      'Click a blue command name on any page to start typing it. Many commands have an `ephemeral` option that decides whether only you or everyone sees the reply.',
      '',
      '### Disclaimer',
      tripsit.disclaimer,
      '',
      '### Privacy',
      `Read our privacy policy at ${tripsit.privacyPolicyUrl}. Use ${mention('privacy get')} to see your data and ${mention('privacy delete')} to delete it.`,
    ].join('\n'),
    buttons: () => [
      linkButton('TripSit', '🌐', tripsit.url),
      linkButton('Webchat', '💬', tripsit.webchat),
      linkButton('TripSit Discord', '🏕️', tripsit.discord),
    ],
  },
  {
    id: 'HarmReduction',
    label: 'Harm Reduction Tools',
    emoji: '🚑',
    description: 'Harm reduction tools and information.',
    title: 'Harm Reduction Tools',
    color: Colors.Red,
    intro: () => [
      'These commands are for harm reduction purposes, and are not intended to replace the advice of a medical professional.',
      '',
      'Harm reduction is a set of practical strategies and ideas aimed at reducing negative consequences associated with drug use. Harm Reduction is also a movement for social justice built on a belief in, and respect for, the rights of people who use drugs.',
    ].join('\n'),
    groups: [
      {
        heading: 'In a difficult moment',
        entries: [
          { commands: ['hr crisis'], text: 'Information that may be helpful in a serious situation.' },
          { commands: ['ems'], text: 'Emergency service numbers for a country.' },
          { commands: ['hr warmline'], text: 'Warmlines, for when you need someone to talk to but don\'t need a hotline.' },
          { commands: ['hr recovery'], text: 'Display the recovery position.' },
          { commands: ['hr serotonin_syndrome'], text: 'Symptoms and treatment of serotonin syndrome.' },
          { commands: ['hr supplies'], text: 'Naloxone access information.' },
          { commands: ['hr breathe'], text: 'Guided breathing exercises.' },
          { commands: ['hr grounding'], text: 'Steps to help you ground yourself.' },
        ],
      },
      {
        heading: 'Substance information',
        entries: [
          { commands: ['drug'], text: 'Drug information from TripSit and PsychonautWiki. Accepts aliases and common names.' },
          { commands: ['combo'], text: 'How two substances combine, from TripSit and PsychonautWiki.' },
          { commands: ['hr combochart'], text: 'TripSit\'s combo chart.' },
          { commands: ['hr guides'], text: 'Guides from the TripSit wiki.' },
          { commands: ['hr mushroom_info'], text: 'Potencies of different mushroom strains.' },
        ],
      },
      {
        heading: 'Drug checking',
        entries: [
          { commands: ['hr drug_checking'], text: 'Drug checking services.' },
          { commands: ['hr testkits', 'drug_testkits'], text: 'How to get test kits, including coupon codes.' },
          { commands: ['hr reagents'], text: 'Reagent colour chart for common substances.' },
        ],
      },
      {
        heading: 'Calculators',
        entries: [
          { commands: ['calc benzo'], text: 'Convert one benzodiazepine to another, very roughly.' },
          { commands: ['calc opioid'], text: 'Convert a dose of one opioid into the equivalent dose of another.' },
          { commands: ['calc dxm', 'calc ketamine', 'calc mdma'], text: 'Dosage information by body weight.' },
          { commands: ['calc psychedelics'], text: 'Tolerance for LSD or mushrooms based on your last dose.' },
          { commands: ['calc nasal'], text: 'Nasal spray solution calculations.' },
        ],
      },
      {
        heading: 'Your tools',
        entries: [
          { commands: ['idose set', 'idose get', 'idose delete'], text: 'A private log of your doses.' },
          { commands: ['lastdose'], text: 'Your most recent dose log entry.' },
          { commands: ['remind_me set', 'remind_me get', 'remind_me delete'], text: 'Set, list and delete reminders.' },
          { commands: ['convert'], text: 'Convert one unit into another.' },
        ],
      },
    ],
  },
  {
    id: 'Fun',
    label: 'Fun',
    emoji: '🎉',
    description: 'Commands for fun and general use.',
    title: 'Fun',
    color: Colors.Fuchsia,
    groups: [
      {
        heading: 'Games',
        entries: [
          { commands: ['rockpaperscissors', 'tictactoe', 'triptacgo'], text: 'Challenge someone to a game.' },
          { commands: ['coinflip'], text: 'Flip a coin.' },
          { commands: ['magick8ball'], text: 'Ask the magick 8-ball a question.' },
        ],
      },
      {
        heading: 'Good vibes',
        entries: [
          { commands: ['kipp'], text: 'Remind everyone to Keep It Positive Please.' },
          { commands: ['hydrate'], text: 'Remind everyone to hydrate.' },
          { commands: ['lovebomb'], text: 'Spread some love.' },
          { commands: ['triptoys'], text: 'Fun toys to play with.' },
        ],
      },
      {
        heading: 'Something to talk about',
        entries: [
          { commands: ['topic'], text: 'A random conversation topic.' },
          { commands: ['fact'], text: 'A random fact.' },
          { commands: ['joke'], text: 'A random joke.' },
          { commands: ['avatar'], text: 'Show someone\'s avatar.' },
        ],
      },
    ],
  },
  {
    id: 'TripSitOnly',
    label: 'TripSit Server',
    emoji: '🏕️',
    description: 'Commands only available in TripSit\'s Discord server.',
    title: 'TripSit Server',
    color: Colors.Green,
    intro: () => `These only work in the [TripSit Discord](${tripsit.discord}).`,
    groups: [
      {
        heading: 'You',
        entries: [
          { commands: ['profile'], text: 'Your profile card: birthday, timezone, activity, karma, TripTokens and level.' },
          { commands: ['levels'], text: 'Your experience, broken down by where you chat. See the TripSit Experience page.' },
          { commands: ['karma'], text: 'Karma you\'ve given and received.' },
          { commands: ['birthday set', 'birthday get'], text: 'Share your birthday (month and day only).' },
          { commands: ['timezone set', 'timezone get'], text: 'Let people know what time it is for you.' },
          { commands: ['learn link', 'learn profile', 'learn unlink'], text: `Connect your [TripSit Learn](${tripsit.learnUrl}) account.` },
        ],
      },
      {
        heading: 'Points and games',
        entries: [
          { commands: ['rpg help', 'rpg town', 'rpg bounties', 'rpg market'], text: 'The TripSit RPG: earn TripTokens and spend them on your profile.' },
          { commands: ['h2flow'], text: 'Points from reacting to the hydrate, move and love reminders in chat.' },
          { commands: ['leaderboard', 'bounty_leaderboard'], text: 'Experience and RPG bounty leaderboards.' },
          { commands: ['counting scores'], text: 'Scores for a counting channel.' },
          { commands: ['werewolf'], text: 'Start a game of Werewolf in the channel: find the wolves before they eat the town.' },
          { commands: ['sheesh lightjoint', 'sheesh passjoint'], text: 'Light up a virtual joint and pass it around.' },
        ],
      },
      {
        heading: 'Community',
        entries: [
          { commands: ['quote get', 'quote random', 'quote delete'], menus: ['Save Quote'], text: 'Save memorable messages and bring them back up.' },
          { commands: ['tent name', 'tent limit', 'tent lock', 'tent level', 'tent add', 'tent ban', 'tent host', 'tent ping'], text: 'Run your own Campfire voice tent.' },
          { commands: ['search define', 'search urbandefine', 'search wikipedia', 'search game', 'search book'], text: 'Look things up without leaving Discord.' },
          { commands: ['dramacounter get', 'dramacounter set'], text: 'How long since the last drama?' },
          { commands: ['selftimeout'], text: 'Time yourself out to take a break. You can\'t undo it!' },
          { commands: ['donate'], text: 'Ways to support TripSit.' },
        ],
      },
      {
        heading: 'Something wrong?',
        entries: [
          { commands: ['report'], menus: ['TripBot Report User', 'TripBot Report Message'], text: 'Report a user or a message to the moderators. Right-click a user or message, then Apps, for the menus.' },
        ],
      },
    ],
  },
  {
    id: 'TripSitExp',
    label: 'TripSit Experience',
    emoji: '🎖️',
    description: 'TripSit\'s experience system.',
    title: 'Experience System',
    color: Colors.Purple,
    intro: () => tripsit.experienceDesc,
  },
  {
    id: 'TripSit',
    label: 'TripSit Sessions',
    emoji: '🛋️',
    description: 'TripSit\'s help system.',
    title: 'TripSit Sessions',
    color: Colors.Purple,
    intro: () => tripsit.tripsitSessionsDesc,
  },
  {
    id: 'Systems',
    label: 'Server Setup',
    emoji: '🔧',
    description: 'Systems you can set up on your server.',
    title: 'Server Setup',
    color: Colors.Orange,
    intro: () => 'TripBot has a few systems you can set up to help manage your server. These need the matching server permissions.',
    groups: [
      {
        heading: 'Systems',
        entries: [
          { commands: ['setup help'], text: 'How the setup command works.' },
          { commands: ['setup tripsit'], text: 'TripSit sessions: a support ticket system for people on substances. See the TripSit Sessions page.' },
          { commands: ['setup techhelp'], text: 'A "talk to moderators" form for any kind of issue, not just technical ones.' },
          { commands: ['setup applications'], text: 'Let people apply for roles, and have staff review and approve or deny them.' },
          { commands: ['setup rules'], text: 'Post your rules, starting from TripSit\'s defaults.' },
          { commands: ['setup ticketbooth'], text: 'A front desk people must click through before they see the rest of the server.' },
          { commands: ['setup helper'], text: 'Information on how to become a helper.' },
        ],
      },
      {
        heading: 'Roles and channels',
        entries: [
          { commands: ['reaction_role help', 'reaction_role custom', 'reaction_role color', 'reaction_role premium_color', 'reaction_role mindset', 'reaction_role pronoun', 'reaction_role notification'], text: 'Messages people react to for roles.' },
          { commands: ['tripsitmode on', 'tripsitmode off'], text: 'Turn tripsit mode on or off for a member.' },
          { commands: ['counting setup', 'counting reset', 'counting end'], text: 'Run a counting channel.' },
          { commands: ['rss add', 'rss list', 'rss remove'], text: 'Post an RSS feed to a channel.' },
          { commands: ['cooperative info', 'cooperative apply', 'cooperative setup', 'cooperative leave', 'cooperative add', 'cooperative remove'], text: 'The TripSit Discord Cooperative.' },
        ],
      },
    ],
  },
  {
    id: 'Team',
    label: 'Team Tools',
    emoji: '🛡️',
    description: 'Commands for TripSit\'s team.',
    title: 'Team Tools',
    color: Colors.DarkRed,
    intro: () => 'Commands TripSit\'s team uses to run the server. Most need a team role or the matching server permission.',
    groups: [
      {
        heading: 'Moderation',
        entries: [
          { commands: ['mod slowmode', 'mod lockdown', 'mod watchuser', 'mod unwatchuser', 'mod link'], text: 'Moderation tools.' },
          { commands: ['mod freezelevel', 'mod unfreezelevel', 'mod frozenlevels'], text: 'Freeze someone\'s level.' },
          { commands: ['purge messages', 'clear-chat'], text: 'Delete messages in bulk.' },
          { commands: ['botmod guild', 'botmod user'], text: 'Bot-wide moderation of a guild or user.' },
          { commands: ['webchat status', 'webchat pause', 'webchat resume', 'webchat ban', 'webchat bans', 'webchat unban'], text: 'Protect the webchat support team.' },
        ],
      },
      {
        heading: 'Running the server',
        entries: [
          { commands: ['team agreement', 'team terms', 'team roster'], text: 'Team documents and roster.' },
          { commands: ['tripsit_stats session', 'tripsit_stats command', 'botstats'], text: 'Stats on TripSit sessions, commands and the bot.' },
          { commands: ['reminder'], text: 'Remind a channel what it is for.' },
          { commands: ['busyness post', 'busyness set'], text: 'The lounge\'s busyness score.' },
          { commands: ['say'], text: 'Say something as TripBot.' },
          { commands: ['issue'], text: 'File an issue on GitHub.' },
          { commands: ['admin rebuild', 'admin deploy', 'admin setstatus', 'admin setavatar', 'admin setbanner', 'admin overwriteuserdata'], text: 'Bot owner only.' },
        ],
      },
    ],
  },
  {
    id: 'Support',
    label: 'Support TripSit',
    emoji: '💸',
    description: 'Support TripSit\'s mission.',
    title: 'TripSit\'s Donation Info',
    color: Colors.Gold,
    intro: () => tripsit.support,
    buttons: () => [
      linkButton('Patreon', '🎩', tripsit.patreon),
      linkButton('Ko-Fi', '☕', tripsit.kofi),
      linkButton('Spread Shop', '👕', tripsit.spreadshop),
      linkButton('Spread Shirt', '👕', tripsit.spreadshirt),
    ],
  },
  {
    id: 'Credits',
    label: 'Credits',
    emoji: '👏',
    description: 'People and projects who have contributed to TripBot.',
    title: 'Credits',
    color: Colors.Orange,
    intro: () => tripsit.credits,
  },
  {
    id: 'Feedback',
    label: 'Feedback / Development',
    emoji: '📢',
    description: 'Provide feedback or get involved in development.',
    title: 'Feedback and Development',
    color: Colors.Green,
    intro: () => tripsit.feedback,
    buttons: () => [
      new ButtonBuilder()
        .setCustomId('feedbackReport')
        .setLabel('Feedback')
        .setEmoji('📢')
        .setStyle(ButtonStyle.Primary),
      linkButton('Github Repo', '🐙', tripsit.github),
    ],
  },
  {
    id: 'Invite',
    label: 'Invite',
    emoji: '💌',
    description: 'Invite TripBot to your server.',
    title: 'Invite TripBot',
    color: Colors.Yellow,
    intro: () => tripsit.inviteInfo,
    buttons: () => [linkButton('Invite', '💌', tripsit.inviteUrl)],
  },
];

// Registered commands left off the help pages on purpose
export const NOT_IN_HELP: Record<string, string> = {
  help: 'This command',
  feedback: 'Opened from the Feedback page button',
  invite: 'Opened from the Invite page button',
  privacy: 'On the Start page',
};

function entryLine(entry: HelpEntry, mention: CommandMention): string {
  const names = [
    ...entry.commands.map(mention),
    ...(entry.menus ?? []).map(menu => `**${menu}**`),
  ];
  return `- ${names.join(' ')} — ${entry.text}`;
}

function navigation(current: string): StringSelectMenuBuilder {
  return new StringSelectMenuBuilder()
    .setCustomId(HELP_MENU_ID)
    .setPlaceholder('Select a Page')
    .addOptions(HELP_PAGES.map(page => new StringSelectMenuOptionBuilder()
      .setLabel(page.label)
      .setValue(page.id)
      .setDescription(page.description)
      .setEmoji(page.emoji)
      .setDefault(page.id === current)));
}

export function renderHelpPage(pageId: string, mention: CommandMention) {
  const page = HELP_PAGES.find(candidate => candidate.id === pageId) ?? HELP_PAGES[0];
  const container = new ContainerBuilder()
    .setAccentColor(page.color)
    .addTextDisplayComponents(text => text.setContent(`## ${page.emoji} ${page.title}`));
  if (page.intro) {
    const intro = page.intro(mention);
    container.addTextDisplayComponents(text => text.setContent(intro));
  }
  (page.groups ?? []).forEach(group => {
    const lines = group.entries.map(entry => entryLine(entry, mention));
    container
      .addSeparatorComponents(separator => separator.setSpacing(SeparatorSpacingSize.Small))
      .addTextDisplayComponents(text => text.setContent([`### ${group.heading}`, ...lines].join('\n')));
  });
  if (page.buttons) {
    const buttons = page.buttons();
    container.addActionRowComponents(row => row.addComponents(buttons));
  }
  container
    .addSeparatorComponents(separator => separator.setSpacing(SeparatorSpacingSize.Large))
    .addActionRowComponents(row => row.addComponents(navigation(page.id)));
  return {
    components: [container],
    flags: MessageFlags.IsComponentsV2 as const,
  };
}

// A help page with clickable command mentions for wherever the interaction happened
export async function helpPage(
  pageId: string,
  interaction: ChatInputCommandInteraction | StringSelectMenuInteraction,
) {
  return renderHelpPage(pageId, await commandMentions(interaction.client, interaction.guild));
}

export async function helpMenu(interaction: StringSelectMenuInteraction) {
  log.info(F, await commandContext(interaction));
  const page = await helpPage(interaction.values[0], interaction);
  // Someone else's public /help stays as it is; whoever used the menu gets the page to themselves
  const owner = interaction.message.interactionMetadata?.user.id;
  if (owner && owner !== interaction.user.id) {
    await interaction.reply({ ...page, flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2] });
    return;
  }
  await interaction.update(page);
}

export const dHelp: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Information about TripBot Commands')
    .setIntegrationTypes([0])
    .addBooleanOption(option => option.setName('ephemeral')
      .setDescription('Set to False to show the response to everyone')) as SlashCommandBuilder,

  async execute(interaction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ?? true;
    await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined });
    await interaction.editReply(await helpPage('Start', interaction));
    return true;
  },
};

export default dHelp;
