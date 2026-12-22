import {
  LabelBuilder, ModalBuilder, TextInputBuilder, TextInputStyle,
} from 'discord.js';

export const WerewolfModalId = {
  DIARY: 'werewolfDiary',
  DIARY_ENTRY: 'werewolfDiaryEntry',
};

export function diaryModal(day: number, interactionId: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(`${WerewolfModalId.DIARY}~${interactionId}`)
    .setTitle(`My Diary on Night ${day}`)
    .addLabelComponents(new LabelBuilder()
      .setLabel('Dear Diary,')
      .setTextInputComponent(new TextInputBuilder()
        .setStyle(TextInputStyle.Paragraph)
        .setCustomId(WerewolfModalId.DIARY_ENTRY)
        .setRequired(true)));
}
