import {
  SlashCommandBuilder,
  ChatInputCommandInteraction,
  Colors,
  MessageFlags,
  ContainerBuilder,
  TextDisplayBuilder,
  SeparatorBuilder,
  SeparatorSpacingSize,
  ButtonStyle,
  ButtonInteraction,
  SectionBuilder,
  ComponentType,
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

const clubForPoints = (totalPoints: number): string => (
  CLUBS.find(([threshold]) => totalPoints >= threshold)?.[1] ?? 'Non-member =('
);

export const dH2flow: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('h2flow')
    .setDescription('Welcome to the H2Flow Club!')
    .setIntegrationTypes([0])
    .addBooleanOption(option => option.setName('ephemeral')
      .setDescription('Set to "True" to show the response only to you')) as SlashCommandBuilder,

  async execute(interaction: ChatInputCommandInteraction) {
    log.info(F, await commandContext(interaction));
    const ephemeral = interaction.options.getBoolean('ephemeral') ? MessageFlags.Ephemeral : undefined;
    await interaction.deferReply({ flags: ephemeral });
    const userData = await getOrCreateUser(interaction.user.id);

    const sparklePoints = userData.sparkle_points;
    const movePoints = userData.move_points;
    const lovePoints = userData.empathy_points;
    const totalPoints = sparklePoints + movePoints + lovePoints;
    const platinumClub = clubForPoints(totalPoints);

    await interaction.editReply({
      components: [
        new ContainerBuilder({
          accent_color: Colors.Blue,
          components: [
            new TextDisplayBuilder().setContent(`### ${interaction.user.displayName}'s H2Flow Progress`).toJSON(),
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(false).toJSON(),
            new TextDisplayBuilder().setContent([
              `**${Math.floor(sparklePoints / 10)}** 🌊 Aqua Badges 🔰 — ${sparklePoints} sparkle points`,
              `**${Math.floor(lovePoints / 10)}** 💖 Love Cups 🏆 — ${lovePoints} empathy points`,
              `**${Math.floor(movePoints / 10)}** 🏃 Move Medals 🏅 — ${movePoints} active points`,
            ].join('\n')).toJSON(),
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true).toJSON(),
            new SectionBuilder({
              components: [
                {
                  type: ComponentType.TextDisplay,
                  content: [
                    `**Total Points:** ${totalPoints}`,
                    `**Club Status:** ${platinumClub}`,
                    '*Keep moving, hydrating, and spreading love!*',
                  ].join('\n'),
                },
              ],
              accessory: {
                type: ComponentType.Button,
                custom_id: 'h2flow_about',
                label: 'About H2Flow',
                style: ButtonStyle.Secondary,
              },
            }).toJSON(),
          ],
        }),
      ],
      flags: MessageFlags.IsComponentsV2,
      allowedMentions: { repliedUser: false },
    });

    return false;
  },
};

export default dH2flow;

export async function H2flowButton(interaction: ButtonInteraction) {
  if (interaction.isButton() && interaction.customId === 'h2flow_about') {
    await interaction.reply({
      components: [
        new ContainerBuilder({
          accent_color: Colors.Purple,
          components: [
            new TextDisplayBuilder().setContent('## What is the H2Flow club?').toJSON(),
            new SeparatorBuilder().setSpacing(SeparatorSpacingSize.Small).setDivider(true).toJSON(),
            new TextDisplayBuilder().setContent([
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
              'Level up enough and we\'ll welcome you to the fabled:',
              '🥇 *H2Flow Club* 🥇',
            ].join('\n')).toJSON(),
          ],
        }),
      ],
      ephemeral: true,
      flags: MessageFlags.IsComponentsV2,
    });
  }
}
