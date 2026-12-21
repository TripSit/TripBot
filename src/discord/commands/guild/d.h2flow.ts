import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  ButtonInteraction,
  ButtonStyle,
  Colors,
  ContainerBuilder,
  MessageFlags,
  SeparatorSpacingSize,
} from 'discord.js';
import { SlashCommand } from '../../@types/commandDef';
import commandContext from '../../utils/context';
import { getOrCreateUser } from '../../../global/utils/dbRecords';

const F = f(__filename);

// Club by total points: the highest threshold reached wins
const CLUBS: [number, string][] = [
  [1000, 'Diamond Club'],
  [900, 'Ruby Club'],
  [800, 'Sapphire Club'],
  [700, 'Emerald Club'],
  [600, 'Platinum Club'],
  [500, 'Gold Club'],
  [400, 'Silver Club'],
  [300, 'Bronze Club'],
  [200, 'Copper Club'],
  [100, 'Tin Club'],
  [50, 'Aluminum Club'],
  [25, 'Steel Club'],
  [10, 'Iron Club'],
  [5, 'Bronze Club'],
  [1, 'Copper Club'],
];

// Custom id of the "About H2Flow" button; buttonClick routes it to H2flowButton
export const H2FLOW_ABOUT_ID = 'h2flow_about';

const clubForPoints = (totalPoints: number): string => (
  CLUBS.find(([threshold]) => totalPoints >= threshold)?.[1] ?? 'Non-member =('
);

export const dH2flow: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('h2flow')
    .setDescription('Welcome to the H2Flow Club!')
    .setIntegrationTypes([0])
    .addBooleanOption(option => option.setName('ephemeral')
      .setDescription('Set to False to show the response to everyone')) as SlashCommandBuilder,

  async execute(interaction: ChatInputCommandInteraction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ?? true;
    await interaction.deferReply({ flags: ephemeral ? MessageFlags.Ephemeral : undefined });
    const userData = await getOrCreateUser(interaction.user.id);

    const sparklePoints = userData.sparkle_points;
    const movePoints = userData.move_points;
    const lovePoints = userData.empathy_points;
    const totalPoints = sparklePoints + movePoints + lovePoints;
    const platinumClub = clubForPoints(totalPoints);

    const progress = new ContainerBuilder()
      .setAccentColor(Colors.Blue)
      .addTextDisplayComponents(text => text.setContent(`### ${interaction.user.displayName}'s H2Flow Progress`))
      .addSeparatorComponents(separator => separator.setSpacing(SeparatorSpacingSize.Small).setDivider(false))
      .addTextDisplayComponents(text => text.setContent([
        `**${Math.floor(sparklePoints / 10)}** 🌊 Aqua Badges 🔰 — ${sparklePoints} sparkle points`,
        `**${Math.floor(lovePoints / 10)}** 💖 Love Cups 🏆 — ${lovePoints} empathy points`,
        `**${Math.floor(movePoints / 10)}** 🏃 Move Medals 🏅 — ${movePoints} active points`,
      ].join('\n')))
      .addSeparatorComponents(separator => separator.setSpacing(SeparatorSpacingSize.Small).setDivider(true))
      .addSectionComponents(section => section
        .addTextDisplayComponents(text => text.setContent([
          `**Total Points:** ${totalPoints}`,
          `**Club Status:** ${platinumClub}`,
          '*Keep moving, hydrating, and spreading love!*',
        ].join('\n')))
        .setButtonAccessory(button => button
          .setCustomId(H2FLOW_ABOUT_ID)
          .setLabel('About H2Flow')
          .setStyle(ButtonStyle.Secondary)));

    await interaction.editReply({
      components: [progress],
      flags: MessageFlags.IsComponentsV2,
    });

    return false;
  },
};

export default dH2flow;

// Anyone can press the button on a public /h2flow reply, so only the person who pressed it sees the explanation
export async function H2flowButton(interaction: ButtonInteraction): Promise<void> {
  const about = new ContainerBuilder()
    .setAccentColor(Colors.Purple)
    .addSectionComponents(section => section
      .addTextDisplayComponents(text => text.setContent(
        '## [What is the H2Flow club?](https://www.youtube.com/watch?v=6r17Ez9V3AQ&t=132s)',
      ))
      .setThumbnailAccessory(thumbnail => thumbnail.setURL('https://i.imgur.com/2niEJJO.png')))
    .addSeparatorComponents(separator => separator.setSpacing(SeparatorSpacingSize.Small).setDivider(true))
    .addTextDisplayComponents(text => text.setContent([
      'These are not useless internet points ✨',
      'This is an emoji-based social 🌐 media experience!',
      'Think about H2Flow as an app 📱 for your health 🩺',
      'Every so often you\'ll see a reminder to be healthy 🧘‍♂️',
      'Move around 🕴, drink some water 💧, or spread love 💖',
      'Perform the action, react to the message, get your points ✨!',
      'You can only get one point ✨ per message, so pay attention!',
      '',
      'If you get enough ✨ then you\'re on your way to your first:',
      '- **🌊AquaBadge🔰**',
      '- **💖LoveCup🏆**',
      '- **🏃Move Medal🏅**',
      '',
      'Get enough 🌊🔰, 💖🏆 or 🏃🏅 and you\'ll level up!',
      'Level up enough and we\'ll welcome you to the fabled:',
      '🥇 *H2Flow Club* 🥇',
    ].join('\n')));

  await interaction.reply({
    components: [about],
    flags: [MessageFlags.Ephemeral, MessageFlags.IsComponentsV2],
  });
}
