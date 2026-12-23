import {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  EmbedBuilder,
  FileUploadBuilder,
  LabelBuilder,
  ModalBuilder,
  StringSelectMenuBuilder,
  TextInputBuilder,
  TextInputStyle,
  UserSelectMenuBuilder,
} from 'discord.js';
import type {
  mediation_document_kind,
  mediation_documents,
  mediation_evidence,
  mediation_follow_ups,
  mediation_participants,
  mediation_responses,
  mediation_role,
  mediation_statements,
} from '@db/tripbot';
import {
  CaseData,
  DOCUMENT_PARTS,
  DOCUMENT_SECTIONS,
  DOCUMENT_TITLES,
  DashboardRow,
  DASHBOARD_GROUPS,
  FIELD_LABELS,
  ITEM_TYPES,
  ItemWithAcks,
  MAX_RESPONDENTS,
  OUTCOME_LABELS,
  ROLE_FIELDS,
  STATUS_LABELS,
  StatementField,
  caseLabel,
  caseStaff,
  isAcknowledged,
  renderDocument,
} from '../../global/commands/g.mediation';
import { TEAM_DOCUMENTS } from '../../global/utils/teamDocuments';
import orDefault from '../../global/utils/orDefault';
import { splitDocument } from './teamShared';

/*
 * Message and form builders for team mediation (docs/mediation.md). Every control's custom id is `med~<action>~...`
 * and is routed by src/discord/utils/mediation.ts, which re-checks the case and the person on every click: these
 * builders only decide what is shown, never who may act.
 */

export const MED = 'med';
export const cid = (...parts: Array<string | number>): string => [MED, ...parts].join('~');

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type View = { content?: string; embeds: EmbedBuilder[]; components: ActionRowBuilder<any>[] };

const COLOR = 0x5865f2;
const FIELD_MAX = 1000;
const DECLINE_MEDIATION = 'Decline mediation';
const VIEW_OVERVIEW = 'View case overview';
const VIEW_AGREEMENTS = 'View proposed agreements';

export const mentionOf = (participant: mediation_participants | undefined): string => (participant?.discord_id
  ? `<@${participant.discord_id}>`
  : '[deleted participant]');

export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

const embed = (title: string, description?: string) => {
  const built = new EmbedBuilder().setColor(COLOR).setTitle(truncate(title, 256));
  return description ? built.setDescription(truncate(description, 4096)) : built;
};

const button = (customId: string, label: string, style = ButtonStyle.Secondary) => new ButtonBuilder()
  .setCustomId(customId)
  .setLabel(label)
  .setStyle(style);

/** Rows of at most five buttons each. */
export function rows(buttons: ButtonBuilder[]): ActionRowBuilder<ButtonBuilder>[] {
  const result: ActionRowBuilder<ButtonBuilder>[] = [];
  for (let start = 0; start < buttons.length; start += 5) {
    result.push(new ActionRowBuilder<ButtonBuilder>().addComponents(buttons.slice(start, start + 5)));
  }
  return result;
}

/** Splits long text over several embeds (one per message), each within Discord's description limit. */
export function pages(title: string, text: string): EmbedBuilder[] {
  const parts = splitDocument(text);
  return parts.map((part, index) => embed(index === 0 ? title : `${title} (continued)`, part));
}

export function teamDocumentReference(): string {
  const { AGREEMENT, TERMS } = TEAM_DOCUMENTS;
  return `The current **${AGREEMENT.title}** (version ${AGREEMENT.version}, \`/team agreement\`) and `
    + `**${TERMS.title}** (version ${TERMS.version}, \`/team terms\`) describe what team members can expect of each `
    + 'other. They apply here as a reference; agreeing to them is not agreeing to any mediation outcome, and you can '
    + 'take part in mediation whether or not you have accepted the latest version.';
}

// ---------------------------------------------------------------------------------------------------------------------
// Panel and intake

export const PANEL_TEXT = 'If you are experiencing an interpersonal issue with another team member, you can request '
  + 'mediation here.\n\nThe purpose of mediation is to help everyone involved understand the situation, address '
  + 'concerns, and work toward a constructive resolution.\n\nYour initial submission will only be accessible to '
  + 'authorized mediators. You will have an opportunity to review your concerns before they are shared with other '
  + 'participants.\n\nMediation is not an automated disciplinary process.';

export function panelView(): View {
  return {
    embeds: [embed('Team mediation', PANEL_TEXT)],
    components: rows([button(cid('start'), 'I have a team issue', ButtonStyle.Primary)]),
  };
}

export function intakeWelcome(data: CaseData): string {
  return `**Welcome to your private intake space for ${caseLabel(data.case.case_number)}.**\n`
    + 'Only you and TripBot can see this channel for now. Nothing is shared and nobody is told until you choose '
    + '**Ready to start mediation**; then your assigned mediator is added here to review your request. Discord '
    + 'server administrators can technically see every channel, including this one.\n\n'
    + '**What to cover**\n'
    + '- **What happened:** please describe the situation you would like addressed. Where possible, focus on specific '
    + 'events, actions, or statements rather than assumptions about someone\'s intentions.\n'
    + '- **How it affected you:** how has this situation affected you, your ability to participate on the team, or '
    + 'your relationship with other team members?\n'
    + '- **Desired resolution:** what would a successful resolution to this situation look like to you? For example '
    + 'an apology or acknowledgment, clarifying a misunderstanding, changes to specific behavior, clearer boundaries, '
    + 'agreed communication expectations, or changes to how responsibilities are handled. You are not limited to '
    + 'these.\n'
    + '- **Supporting evidence (optional):** screenshots, message links, conversation logs, written statements or '
    + 'other files. Evidence is kept with your name on it and treated as material you provided, not as verified fact.'
    + '\n\nYour draft is saved as you go. You can come back any time with `/team mediation start`.';
}

const EDIT_LABELS: Record<mediation_role, Partial<Record<StatementField, string>>> = {
  REPORTER: { account: 'Edit description', impact: 'Edit impact', desired_resolution: 'Edit desired resolution' },
  RESPONDENT: {
    account: 'Edit my account',
    corrections: 'Edit corrections',
    context: 'Edit context',
    concerns: 'Edit my concerns',
    desired_resolution: 'Edit desired resolution',
  },
};

const FIELD_HELP: Record<StatementField, { label: string; description: string }> = {
  account: {
    label: 'What happened?',
    description: 'Focus on specific events, actions or statements rather than assumptions about intentions.',
  },
  impact: {
    label: 'How has this affected you?',
    description: 'Your ability to take part on the team, or your relationships with other team members.',
  },
  corrections: {
    label: 'Corrections or disagreements',
    description: 'Anything in the concerns shared with you that you see differently or believe is inaccurate.',
  },
  context: {
    label: 'Additional context',
    description: 'Anything else that would help the mediator understand the situation.',
  },
  concerns: {
    label: 'Concerns of your own',
    description: 'Any concerns you have about the situation or the people involved.',
  },
  desired_resolution: {
    label: 'What would a good resolution look like?',
    description: 'For example an apology, clarifying a misunderstanding, clearer boundaries or expectations.',
  },
};

const EVIDENCE_ICONS = { TEXT: '📝', LINK: '🔗', FILE: '📎' } as const;

function evidenceLine(item: mediation_evidence, guildId: string): string {
  const where = item.channel_id && item.message_id
    ? ` ([view](https://discord.com/channels/${guildId}/${item.channel_id}/${item.message_id}))`
    : '';
  const link = item.link ? ` ${item.link}` : '';
  return `${EVIDENCE_ICONS[item.kind]} ${truncate(item.description, 200)}${link}${where}`;
}

export function evidenceSummary(evidence: mediation_evidence[], guildId: string): string {
  if (evidence.length === 0) return 'None added (optional)';
  return truncate(evidence.map(item => evidenceLine(item, guildId)).join('\n'), FIELD_MAX);
}

function statementGuidance(data: CaseData, participant: mediation_participants, editable: boolean): string {
  if (participant.role === 'RESPONDENT') {
    return editable
      ? 'Share your perspective using the buttons below. Your statement is private to you and your mediator; the '
        + 'person who requested mediation cannot see this channel. When it is ready, choose **Submit my statement**.'
      : 'Your statement has been submitted to your mediator. You can still add evidence.';
  }
  if (data.case.status === 'AWAITING_REPORTER_INFORMATION') {
    return `**Your mediator asked for more information:**\n> ${truncate(data.case.info_request ?? '', 1500)}\n\n`
      + 'Your earlier submission is kept. Edit what you need to, then choose **Ready to start mediation** again.';
  }
  return editable
    ? 'Review your request below. Nobody else can see it until you choose **Ready to start mediation**.'
    : 'Your request has been submitted for review. Your mediator can now see this channel and may message you here.';
}

/** The participant's own statement, as a review they can edit while their statement is open. */
export function statementView(
  data: CaseData,
  participant: mediation_participants,
  statement: mediation_statements | null,
  evidence: mediation_evidence[],
  editable: boolean,
): View {
  const reporter = participant.role === 'REPORTER';
  const view = embed(
    `${caseLabel(data.case.case_number)} · ${reporter ? 'Your mediation request' : 'Your statement'}`,
    statementGuidance(data, participant, editable),
  );
  if (reporter) {
    const named = data.participants.filter(entry => entry.role === 'RESPONDENT').map(mentionOf).join(', ');
    view.addFields({ name: 'Who is involved', value: named || '*Not chosen yet*' });
  }
  ROLE_FIELDS[participant.role].forEach(field => view.addFields({
    name: FIELD_LABELS[field],
    value: truncate(orDefault(statement?.[field]?.trim(), '*Not written yet*'), FIELD_MAX),
  }));
  view.addFields({ name: 'Supporting evidence', value: evidenceSummary(evidence, data.case.guild_id) });
  if (statement) {
    view.setFooter({ text: `Version ${statement.version} · ${statement.confirmed_at ? 'submitted' : 'draft'}` });
  }
  const caseId = data.case.id;
  const components: ActionRowBuilder<any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (editable && reporter && data.case.status === 'DRAFT') {
    const respondentIds = data.participants
      .filter(entry => entry.role === 'RESPONDENT' && entry.discord_id)
      .map(entry => entry.discord_id as string);
    const select = new UserSelectMenuBuilder()
      .setCustomId(cid('who', caseId))
      .setPlaceholder('Who is involved? Choose the team members')
      .setMinValues(1)
      .setMaxValues(MAX_RESPONDENTS);
    if (respondentIds.length > 0) select.setDefaultUsers(respondentIds);
    components.push(new ActionRowBuilder<UserSelectMenuBuilder>().addComponents(select));
  }
  const edits = editable
    ? ROLE_FIELDS[participant.role].map(field => button(
      cid('field', caseId, field),
      EDIT_LABELS[participant.role][field] as string,
    ))
    : [];
  const submitLabel = reporter ? 'Ready to start mediation' : 'Submit my statement';
  const submit = editable ? [button(cid('submit', caseId), submitLabel, ButtonStyle.Success)] : [];
  components.push(...rows(edits), ...rows([
    button(cid('ev', caseId), 'Manage evidence'),
    button(cid('full', caseId, participant.id), 'View full text'),
    ...submit,
    button(cid('withdraw', caseId), reporter ? 'Withdraw request' : 'Withdraw from mediation', ButtonStyle.Danger),
  ]));
  return { embeds: [view], components };
}

export function statementText(participant: mediation_participants, statements: mediation_statements[]): string {
  if (statements.length === 0) return `${mentionOf(participant)} has not written a statement.`;
  return statements.map(statement => {
    const fields = ROLE_FIELDS[participant.role]
      .map(field => `__${FIELD_LABELS[field]}__\n${orDefault(statement[field]?.trim(), '*Not written*')}`)
      .join('\n\n');
    const state = statement.confirmed_at ? 'submitted' : 'draft, not submitted';
    return `**${mentionOf(participant)} · version ${statement.version} (${state})**\n${fields}`;
  }).join('\n\n');
}

export function fieldModal(caseId: string, field: StatementField, current: string | null | undefined): ModalBuilder {
  const input = new TextInputBuilder()
    .setCustomId('value')
    .setStyle(TextInputStyle.Paragraph)
    .setRequired(true)
    .setMaxLength(4000);
  if (current) input.setValue(current);
  return new ModalBuilder()
    .setCustomId(cid('field', caseId, field))
    .setTitle(truncate(FIELD_LABELS[field], 45))
    .addLabelComponents(new LabelBuilder()
      .setLabel(FIELD_HELP[field].label)
      .setDescription(FIELD_HELP[field].description)
      .setTextInputComponent(input));
}

// ---------------------------------------------------------------------------------------------------------------------
// Evidence

export function evidenceView(data: CaseData, evidence: mediation_evidence[]): View {
  const view = embed(
    `${caseLabel(data.case.case_number)} · Your evidence`,
    'Evidence is optional and private to you and your mediator unless your mediator asks you about sharing it. It is '
      + 'recorded as material you provided, not as verified fact. Message links are only stored, never opened by '
      + 'TripBot. Files are posted in your private channel so they stay access-controlled; TripBot accepts images, '
      + 'PDFs and plain text files of up to 10 MB.',
  ).addFields({ name: 'On record', value: evidenceSummary(evidence, data.case.guild_id) });
  const components: ActionRowBuilder<any>[] = rows([ // eslint-disable-line @typescript-eslint/no-explicit-any
    button(cid('evAdd', data.case.id, 'TEXT'), 'Add a written statement or log'),
    button(cid('evAdd', data.case.id, 'LINK'), 'Add a message link'),
    button(cid('evAdd', data.case.id, 'FILE'), 'Add files'),
  ]);
  if (evidence.length > 0) {
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(cid('evDel', data.case.id))
      .setPlaceholder('Remove an item')
      .addOptions(evidence.slice(0, 25).map(item => ({
        label: truncate(`${item.kind.toLowerCase()}: ${item.description}`, 100),
        value: item.id,
      })))));
  }
  return { embeds: [view], components };
}

const textInput = (id: string, style: TextInputStyle, max: number, required = true) => new TextInputBuilder()
  .setCustomId(id)
  .setStyle(style)
  .setRequired(required)
  .setMaxLength(max);

export function evidenceModal(caseId: string, kind: 'TEXT' | 'LINK' | 'FILE'): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(cid('evAdd', caseId, kind));
  const description = new LabelBuilder()
    .setLabel(kind === 'TEXT' ? 'Title' : 'What does this show?')
    .setTextInputComponent(textInput('description', TextInputStyle.Short, 200, kind !== 'FILE'));
  if (kind === 'TEXT') {
    return modal.setTitle('Add a written statement or log').addLabelComponents(description, new LabelBuilder()
      .setLabel('Statement or conversation log')
      .setDescription('Paste or write it here. Please do not include passwords or private contact details.')
      .setTextInputComponent(textInput('text', TextInputStyle.Paragraph, 4000)));
  }
  if (kind === 'LINK') {
    return modal.setTitle('Add a message link').addLabelComponents(new LabelBuilder()
      .setLabel('Message link')
      .setDescription('Right-click (or long-press) a message in this server, then Copy Message Link.')
      .setTextInputComponent(textInput('link', TextInputStyle.Short, 200)), description);
  }
  return modal.setTitle('Add files').addLabelComponents(new LabelBuilder()
    .setLabel('Files')
    .setDescription('Images, PDFs or plain text, up to 10 MB each.')
    .setFileUploadComponent(new FileUploadBuilder().setCustomId('files').setMinValues(1).setMaxValues(5)), description);
}

// ---------------------------------------------------------------------------------------------------------------------
// Respondent invitation

export const INVITATION_TEXT = 'A team member has requested mediation concerning a situation involving you.\n\nNo '
  + 'conclusions have been reached. You will have an opportunity to review the concerns, provide your perspective, '
  + 'submit relevant evidence, and participate in determining a resolution.\n\nThe purpose of this process is to '
  + 'address the situation constructively and fairly.';

export function invitationView(data: CaseData, participant: mediation_participants): View {
  const view = embed(`${caseLabel(data.case.case_number)} · Mediation invitation`, INVITATION_TEXT).addFields(
    {
      name: 'This channel',
      value: 'Only you, your mediator and TripBot can see this channel; the person who requested mediation cannot. '
        + 'Discord server administrators can technically see every channel.',
    },
    { name: 'Team Agreement and Terms', value: teamDocumentReference() },
    {
      name: 'Your choice',
      value: 'Taking part is voluntary. Declining is recorded only as a decision not to take part; it is not treated '
        + 'as an admission of anything.',
    },
  );
  return {
    content: mentionOf(participant),
    embeds: [view],
    components: rows([
      button(cid('concerns', data.case.id), 'Review concerns', ButtonStyle.Primary),
      button(cid('accept', data.case.id), 'Accept mediation', ButtonStyle.Success),
      button(cid('clarify', data.case.id), 'Request clarification'),
      button(cid('decline', data.case.id), DECLINE_MEDIATION, ButtonStyle.Danger),
    ]),
  };
}

export function reasonModal(
  customId: string,
  title: string,
  label: string,
  description: string,
  required = false,
  value?: string,
): ModalBuilder {
  const input = textInput('text', TextInputStyle.Paragraph, 2000, required);
  if (value) input.setValue(value);
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(truncate(title, 45))
    .addLabelComponents(new LabelBuilder().setLabel(label).setDescription(description).setTextInputComponent(input));
}

// ---------------------------------------------------------------------------------------------------------------------
// Mediator-written documents

const RESPONSE_BUTTONS: Record<mediation_document_kind, Array<[string, string, ButtonStyle]>> = {
  INVITATION: [['A', 'This is accurate', ButtonStyle.Success], ['C', 'Request a change', ButtonStyle.Secondary]],
  OVERVIEW: [['A', 'This is accurate', ButtonStyle.Success], ['C', 'Request a correction', ButtonStyle.Secondary]],
  RESOLUTION: [
    ['A', 'I agree to this resolution', ButtonStyle.Success],
    ['C', 'I would like changes', ButtonStyle.Secondary],
    ['D', 'I do not agree', ButtonStyle.Danger],
  ],
};

const DOCUMENT_INTROS: Record<mediation_document_kind, string> = {
  INVITATION: 'Your mediator wrote this summary of your concerns to share with the other participants. Please check '
    + 'that it is fair and accurate.',
  OVERVIEW: 'Your mediator prepared this shared overview from everyone\'s statements. Please check it and ask for a '
    + 'correction if anything is wrong.',
  RESOLUTION: 'Your mediator proposes this resolution. Each participant decides individually; your decision is '
    + 'recorded for this exact version and you can change it until the mediator finalizes the case.',
};

/** A published document: its pages, with the response buttons and the response count on the last one. */
export function documentViews(
  data: CaseData,
  document: mediation_documents,
  responses: mediation_responses[],
  responderCount: number,
): View[] {
  const title = `${caseLabel(data.case.case_number)} · ${DOCUMENT_TITLES[document.kind]} · version ${document.version}`;
  const changed = document.version > 1 && document.changed.length > 0
    ? `\n\n**Changed since version ${document.version - 1}:** ${document.changed.join(', ')}`
    : '';
  const views = pages(title, `${DOCUMENT_INTROS[document.kind]}${changed}\n\n${renderDocument(document)}`)
    .map((page): View => ({ embeds: [page], components: [] }));
  const last = views[views.length - 1];
  last.embeds[0].setFooter({ text: `Responses so far: ${responses.length} of ${responderCount}` });
  if (document.status === 'PUBLISHED') {
    last.components = rows(RESPONSE_BUTTONS[document.kind].map(([code, label, style]) => button(
      cid('resp', data.case.id, document.id, code),
      label,
      style,
    )));
  }
  return views;
}

export function documentModal(
  caseId: string,
  kind: mediation_document_kind,
  part: number,
  values: Record<string, string>,
): ModalBuilder {
  const keys = DOCUMENT_PARTS[kind][part];
  const parts = DOCUMENT_PARTS[kind].length;
  const suffix = parts > 1 ? ` (${part + 1}/${parts})` : '';
  return new ModalBuilder()
    .setCustomId(cid('m', caseId, 'doc', kind, part))
    .setTitle(truncate(`${DOCUMENT_TITLES[kind]}${suffix}`, 45))
    .addLabelComponents(DOCUMENT_SECTIONS[kind].filter(section => keys.includes(section.key)).map(section => {
      const max = section.max ?? 4000;
      const input = textInput(section.key, section.max ? TextInputStyle.Short : TextInputStyle.Paragraph, max)
        .setRequired(Boolean(section.required));
      if (values[section.key]) input.setValue(truncate(values[section.key], max));
      return new LabelBuilder().setLabel(truncate(section.label, 45)).setTextInputComponent(input);
    }));
}

// ---------------------------------------------------------------------------------------------------------------------
// Shared mediation

export const WELCOME_TEXT = 'Welcome to your mediation session.\n\nThe purpose of this discussion is to understand the '
  + 'concerns raised, give everyone involved an opportunity to be heard, and work toward a constructive resolution.'
  + '\n\nThis is not a debate that someone needs to win.\n\nPlease focus on specific behaviors and events, avoid '
  + 'personal attacks, and allow others an opportunity to explain their perspective.\n\nYour mediator will help '
  + 'guide the conversation and document any agreements reached.';

export function sharedWelcome(data: CaseData): View {
  const mediators = caseStaff(data).map(id => `<@${id}>`).join(', ') || 'not assigned';
  return {
    content: data.participants.filter(entry => entry.status === 'SUBMITTED').map(mentionOf).join(' '),
    embeds: [embed(`${caseLabel(data.case.case_number)} · Shared mediation`, WELCOME_TEXT).addFields(
      { name: 'Mediator', value: mediators },
      { name: 'Team Agreement and Terms', value: teamDocumentReference() },
      {
        name: 'Privacy',
        value: 'Only the participants, the mediator and TripBot can see this channel. Discord server administrators '
          + 'can technically see every channel. TripBot does not read, analyze or moderate this conversation.',
      },
    )],
    components: [],
  };
}

export function participantControls(data: CaseData): View {
  const caseId = data.case.id;
  return {
    embeds: [embed('Participant controls', 'Use these at any time. Requests go privately to your mediator in your own '
      + 'intake channel. Asking for a break does not pause the discussion for everyone; your mediator decides that.')],
    components: rows([
      button(cid('pov', caseId), VIEW_OVERVIEW),
      button(cid('pprop', caseId), VIEW_AGREEMENTS),
      button(cid('ev', caseId), 'Submit evidence'),
      button(cid('sig', caseId, 'private'), 'Talk privately with the mediator'),
      button(cid('sig', caseId, 'break'), 'Request a break'),
      button(cid('sig', caseId, 'ready'), 'Ready to discuss a resolution', ButtonStyle.Success),
      button(cid('withdraw', caseId), 'Withdraw from mediation', ButtonStyle.Danger),
      button(cid('staff', caseId), 'Mediator controls', ButtonStyle.Primary),
    ]),
  };
}

function ackLine(data: CaseData, item: ItemWithAcks): string {
  if (item.participant_ids.length === 0) return '';
  if (isAcknowledged(item)) return '\n\n✅ Acknowledged by everyone asked.';
  const waiting = item.participant_ids
    .filter(id => !item.acks.some(ack => ack.participant_id === id))
    .map(id => mentionOf(data.participants.find(participant => participant.id === id)));
  const count = `${item.acks.length} of ${item.participant_ids.length}`;
  return `\n\nAcknowledged by ${count}. Waiting for: ${waiting.join(', ')}`;
}

export function itemView(data: CaseData, item: ItemWithAcks): View {
  const { label } = ITEM_TYPES[item.type];
  if (item.removed_at) {
    return { embeds: [embed(`${label} (removed by the mediator)`, '~~This record was removed.~~')], components: [] };
  }
  const owner = data.participants.find(participant => participant.id === item.participant_ids[0]);
  const responsible = item.type === 'COMMITMENT'
    ? `**Responsible:** ${mentionOf(owner)}\n`
      + '*Proposed: it becomes a commitment only once the responsible participant acknowledges it.*\n\n'
    : '';
  const needsAck = item.participant_ids.length > 0 && !isAcknowledged(item);
  const ack = button(cid('ack', data.case.id, item.id), 'I acknowledge this', ButtonStyle.Success);
  return {
    embeds: [embed(label, `${responsible}${item.content}${ackLine(data, item)}`)],
    components: needsAck ? rows([ack]) : [],
  };
}

export function itemsText(data: CaseData, items: ItemWithAcks[]): string {
  if (items.length === 0) return 'No records yet.';
  return items.map((item, index) => {
    const state = isAcknowledged(item) ? 'acknowledged' : 'awaiting acknowledgment';
    const status = item.participant_ids.length === 0 ? '' : ` (${state})`;
    const responsible = item.type === 'COMMITMENT'
      ? ` ${mentionOf(data.participants.find(participant => participant.id === item.participant_ids[0]))}:`
      : '';
    return `${index + 1}. **${ITEM_TYPES[item.type].label}${status}**${responsible} ${item.content}`;
  }).join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Mediator controls

function caseSummary(data: CaseData, followUp: mediation_follow_ups | null): EmbedBuilder {
  const { case: row } = data;
  const people = data.participants.map(participant => `${mentionOf(participant)}: `
    + `${participant.role === 'REPORTER' ? 'requested mediation' : 'named'} · ${participant.status.toLowerCase()}`);
  const mediators = [row.mediator_id, ...row.co_mediator_ids].filter(Boolean).map(id => `<@${id}>`).join(', ');
  const view = embed(`${caseLabel(row.case_number)} · Mediator controls`)
    .addFields(
      { name: 'Status', value: STATUS_LABELS[row.status], inline: true },
      { name: 'Mediator', value: mediators || 'Unassigned', inline: true },
      { name: 'Participants', value: truncate(people.join('\n') || 'None', FIELD_MAX) },
    )
    .setFooter({
      text: 'Only this case\'s mediators can use these controls. Private notes are never shown to participants.',
    });
  if (row.channel_id) view.addFields({ name: 'Shared channel', value: `<#${row.channel_id}>`, inline: true });
  if (row.outcome) view.addFields({ name: 'Outcome', value: OUTCOME_LABELS[row.outcome], inline: true });
  if (followUp) {
    view.addFields({ name: 'Follow-up', value: `<t:${Math.floor(followUp.due_at.getTime() / 1000)}:D>`, inline: true });
  }
  return view;
}

const staff = (caseId: string, op: string, label: string, style = ButtonStyle.Secondary, ...args: string[]) => button(
  cid('m', caseId, op, ...args),
  label,
  style,
);

function phaseButtons(data: CaseData, followUp: mediation_follow_ups | null): ButtonBuilder[] {
  const { id } = data.case;
  const lead = staff(id, 'lead', 'Redirect to leadership review', ButtonStyle.Danger);
  const end = staff(id, 'end', 'End case', ButtonStyle.Danger);
  switch (data.case.status) {
    case 'AWAITING_MEDIATOR_REVIEW':
      return [
        staff(id, 'approve', 'Approve mediation', ButtonStyle.Success),
        staff(id, 'info', 'Request more information'),
        lead,
        staff(id, 'decline', DECLINE_MEDIATION, ButtonStyle.Danger),
      ];
    case 'AWAITING_REPORTER_INFORMATION':
      return [lead, staff(id, 'decline', DECLINE_MEDIATION, ButtonStyle.Danger)];
    case 'AWAITING_RESPONDENT':
      return [
        staff(id, 'doc', 'Write invitation summary', ButtonStyle.Primary, 'INVITATION', '0'),
        staff(id, 'invpub', 'Show summary to reporter'),
        staff(id, 'invsend', 'Send invitations', ButtonStyle.Success),
        lead,
        end,
      ];
    case 'READY_FOR_MEDIATION':
      return [
        staff(id, 'doc', 'Edit overview (1/2)', ButtonStyle.Primary, 'OVERVIEW', '0'),
        staff(id, 'doc', 'Edit overview (2/2)', ButtonStyle.Primary, 'OVERVIEW', '1'),
        staff(id, 'ovpub', 'Share overview for review'),
        staff(id, 'start', 'Start shared mediation', ButtonStyle.Success),
        lead,
        end,
      ];
    case 'ESCALATED':
      return [end];
    case 'CLOSED':
      return [
        button(cid('rep', id), 'View case report'),
        ...(followUp ? [
          staff(id, 'fu', 'Commitments fulfilled', ButtonStyle.Success, 'FULFILLED'),
          staff(id, 'fu', 'Additional discussion needed', ButtonStyle.Secondary, 'MORE_DISCUSSION'),
          staff(id, 'fu', 'Reschedule follow-up', ButtonStyle.Secondary, 'RESCHEDULED'),
          staff(id, 'fu', 'No further action', ButtonStyle.Secondary, 'NO_ACTION'),
        ] : []),
      ];
    default:
      return [
        button(cid('pov', id), VIEW_OVERVIEW),
        staff(id, 'doc', 'Edit overview (1/2)', ButtonStyle.Secondary, 'OVERVIEW', '0'),
        staff(id, 'doc', 'Edit overview (2/2)', ButtonStyle.Secondary, 'OVERVIEW', '1'),
        staff(id, 'ovpub', 'Publish overview'),
        staff(id, 'recs', 'Manage records'),
        staff(id, 'q', 'Post discussion question'),
        staff(id, 'req', 'Request participant response'),
        data.case.status === 'PAUSED'
          ? staff(id, 'resume', 'Resume mediation', ButtonStyle.Success)
          : staff(id, 'pause', 'Pause mediation'),
        staff(id, 'doc', 'Propose resolution (1/2)', ButtonStyle.Primary, 'RESOLUTION', '0'),
        staff(id, 'doc', 'Resolution (2/2)', ButtonStyle.Primary, 'RESOLUTION', '1'),
        ...(Object.keys(ITEM_TYPES) as Array<keyof typeof ITEM_TYPES>)
          .map(type => staff(id, 'item', `+ ${ITEM_TYPES[type].label}`, ButtonStyle.Secondary, type)),
        staff(id, 'respub', 'Publish resolution', ButtonStyle.Success),
        staff(id, 'end', 'End mediation', ButtonStyle.Danger),
        lead,
      ];
  }
}

export function staffPanel(data: CaseData, followUp: mediation_follow_ups | null): View {
  const { id } = data.case;
  const common = [
    staff(id, 'sub', 'View submissions'),
    staff(id, 'ev', 'View evidence'),
    staff(id, 'notes', 'Private notes'),
    staff(id, 'note', 'Add private note'),
    ...(data.case.status === 'CLOSED' ? [] : [staff(id, 'assign', 'Assign mediator')]),
  ];
  return {
    embeds: [caseSummary(data, followUp)],
    components: [...rows(common), ...rows(phaseButtons(data, followUp))].slice(0, 5),
  };
}

type SelectField = {
  id: string;
  label: string;
  options: Array<{ label: string; value: string }>;
  max?: number;
  required?: boolean;
};

export function selectModal(
  customId: string,
  title: string,
  selects: SelectField[],
  text?: { label: string; description: string; value?: string },
): ModalBuilder {
  const modal = new ModalBuilder().setCustomId(customId).setTitle(truncate(title, 45));
  selects.forEach(select => modal.addLabelComponents(new LabelBuilder()
    .setLabel(select.label)
    .setStringSelectMenuComponent(new StringSelectMenuBuilder()
      .setCustomId(select.id)
      .setRequired(select.required ?? true)
      .setMinValues(select.required === false ? 0 : 1)
      .setMaxValues(Math.min(select.max ?? 1, select.options.length))
      .addOptions(select.options.slice(0, 25)))));
  if (text) {
    const input = textInput('text', TextInputStyle.Paragraph, 2000);
    if (text.value) input.setValue(text.value);
    modal.addLabelComponents(new LabelBuilder()
      .setLabel(text.label)
      .setDescription(text.description)
      .setTextInputComponent(input));
  }
  return modal;
}

export function outcomeSelect(caseId: string): View {
  return {
    embeds: [embed('Choose how this case ends', 'TripBot only records the outcome you choose. An outcome is not a '
      + 'finding of misconduct, and declining or withdrawing never implies wrongdoing.')],
    components: [new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(cid('m', caseId, 'outcome'))
      .setPlaceholder('Outcome')
      .addOptions(Object.entries(OUTCOME_LABELS).map(([value, label]) => ({ label, value }))))],
  };
}

export function recordsView(data: CaseData, items: ItemWithAcks[]): View {
  const components: ActionRowBuilder<any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (items.length > 0) {
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(cid('m', data.case.id, 'rec'))
      .setPlaceholder('Choose a record to edit, move or remove')
      .addOptions(items.slice(0, 25).map((item, index) => ({
        label: truncate(`${index + 1}. ${ITEM_TYPES[item.type].label}: ${item.content}`, 100),
        value: item.id,
      })))));
  }
  const [summary] = pages(`${caseLabel(data.case.case_number)} · Records`, itemsText(data, items));
  return { embeds: [summary], components };
}

export function recordControls(caseId: string, itemId: string): ActionRowBuilder<ButtonBuilder>[] {
  return rows([
    staff(caseId, 'recedit', 'Edit', ButtonStyle.Primary, itemId),
    staff(caseId, 'recmove', 'Move up', ButtonStyle.Secondary, itemId, 'up'),
    staff(caseId, 'recmove', 'Move down', ButtonStyle.Secondary, itemId, 'down'),
    staff(caseId, 'recdel', 'Remove', ButtonStyle.Danger, itemId),
  ]);
}

// ---------------------------------------------------------------------------------------------------------------------
// Dashboards

export const PAGE_SIZE = 10;

function viewerNote(row: CaseData, viewerId: string | undefined): string {
  const self = viewerId ? row.participants.find(p => p.discord_id === viewerId) : undefined;
  if (!self) return '';
  const how = self.role === 'REPORTER' ? 'requested it' : 'were named';
  return ` · you ${how} (${self.status.toLowerCase()})`;
}

function dashboardLine(row: CaseData, viewerId?: string): string {
  const { case: entry } = row;
  const people = viewerId ? '' : `${row.participants.map(mentionOf).join(', ')} · `;
  const mediator = entry.mediator_id ? `<@${entry.mediator_id}>` : 'unassigned';
  const outcome = entry.outcome ? ` · ${OUTCOME_LABELS[entry.outcome]}` : '';
  const opened = `<t:${Math.floor(entry.created_at.getTime() / 1000)}:d>`;
  return `**${caseLabel(entry.case_number)}** · ${STATUS_LABELS[entry.status]}${outcome} · mediator ${mediator} · `
    + `${people}opened ${opened}${viewerNote(row, viewerId)}`;
}

/** The mediator dashboard: this page's cases grouped by status, with paging and a case picker. */
export function staffDashboard(list: DashboardRow[], page: number, token: string): View {
  const last = Math.max(0, Math.ceil(list.length / PAGE_SIZE) - 1);
  const current = Math.min(Math.max(page, 0), last);
  const slice = list.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE);
  const text = DASHBOARD_GROUPS
    .map(group => [group, slice.filter(row => row.group === group.key)] as const)
    .filter(([, entries]) => entries.length > 0)
    .map(([group, entries]) => `**${group.label}**\n${entries.map(row => dashboardLine(row)).join('\n')}`)
    .join('\n\n');
  const view = embed('Team mediation cases', truncate(text || 'No cases match.', 4096))
    .setFooter({ text: `Page ${current + 1} of ${last + 1} · ${list.length} case(s)` });
  const components: ActionRowBuilder<any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (slice.length > 0) {
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(cid('open', '-'))
      .setPlaceholder('Open a case')
      .addOptions(slice.map(row => ({
        label: `${caseLabel(row.case.case_number)} · ${STATUS_LABELS[row.case.status]}`,
        value: row.case.id,
      })))));
  }
  components.push(...rows([
    button(cid('page', '-', current - 1, token), 'Previous').setDisabled(current === 0),
    button(cid('page', '-', current + 1, token), 'Next').setDisabled(current >= last),
  ]));
  return { embeds: [view], components };
}

/** A person's own cases, without anything from other people's submissions. */
export function personalDashboard(list: CaseData[], viewerId: string): View {
  const lines = list.map(row => {
    const participant = row.participants.find(p => p.discord_id === viewerId);
    const channels = [participant?.channel_id, row.case.channel_id].filter(Boolean).map(id => ` · <#${id}>`).join('');
    return `${dashboardLine(row, viewerId)}${channels}`;
  });
  const components: ActionRowBuilder<any>[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
  if (list.length > 0) {
    components.push(new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(new StringSelectMenuBuilder()
      .setCustomId(cid('mine', '-'))
      .setPlaceholder('Open your controls for a case')
      .addOptions(list.slice(0, 25).map(row => ({
        label: `${caseLabel(row.case.case_number)} · ${STATUS_LABELS[row.case.status]}`,
        value: row.case.id,
      })))));
  }
  const text = lines.join('\n') || 'You are not part of any mediation case.';
  return {
    embeds: [embed('Your mediation cases', truncate(text, 4096))],
    components,
  };
}

export function noticeEmbed(title: string, text: string): EmbedBuilder {
  return embed(title, text);
}

export function noticeView(data: CaseData, text: string, buttons: ButtonBuilder[] = []): View {
  return { embeds: [embed(caseLabel(data.case.case_number), text)], components: rows(buttons) };
}

export const controlsButton = (caseId: string): ButtonBuilder => button(
  cid('staff', caseId),
  'Mediator controls',
  ButtonStyle.Primary,
);

export const reportButton = (caseId: string): ButtonBuilder => button(cid('rep', caseId), 'View case report');

export function closedView(data: CaseData): View {
  const outcome = OUTCOME_LABELS[data.case.outcome ?? 'UNRESOLVED'];
  return noticeView(
    data,
    `This case is closed: **${outcome}**. A mediation outcome is not a finding of misconduct.`,
    [reportButton(data.case.id)],
  );
}

export const LEFT_TEXT = 'You are no longer taking part in this case, and nothing further is expected of you. '
  + 'Declining or withdrawing is never treated as an admission of anything.';

/** A person's own summary of a case they are part of, from /team mediation status. */
export function participantSummary(data: CaseData, participant: mediation_participants): View {
  const { case: row } = data;
  const part = participant.role === 'REPORTER' ? 'you requested mediation' : 'you were invited';
  const lines = [`**Status:** ${STATUS_LABELS[row.status]}`];
  if (row.outcome) lines.push(`**Outcome:** ${OUTCOME_LABELS[row.outcome]}`);
  lines.push(`**Your part:** ${part} (${participant.status.toLowerCase()})`);
  if (participant.channel_id) lines.push(`**Your private channel:** <#${participant.channel_id}>`);
  const buttons: ButtonBuilder[] = [];
  if (row.channel_id && row.mediation_started_at) {
    lines.push(`**Shared channel:** <#${row.channel_id}>`);
    buttons.push(button(cid('pov', row.id), VIEW_OVERVIEW), button(cid('pprop', row.id), VIEW_AGREEMENTS));
  }
  if (row.status === 'CLOSED') buttons.push(reportButton(row.id));
  return noticeView(data, lines.join('\n'), buttons);
}

function evidenceDetail(item: mediation_evidence, guildId: string): string {
  const lines = [evidenceLine(item, guildId)];
  if (item.text) lines.push(item.text.split('\n').map(line => `> ${line}`).join('\n'));
  return lines.join('\n');
}

/** Every participant's evidence, in full, for the case's mediators. */
export function evidenceText(data: CaseData, evidence: mediation_evidence[]): string {
  const sections = data.participants.map(participant => {
    const own = evidence.filter(item => item.participant_id === participant.id);
    if (own.length === 0) return '';
    const lines = own.map(item => evidenceDetail(item, data.case.guild_id)).join('\n');
    return `**Evidence from ${mentionOf(participant)}**\n${lines}`;
  }).filter(Boolean);
  return sections.join('\n\n') || 'No evidence on record.';
}

export function pageViews(title: string, text: string): View[] {
  return pages(title, text).map(page => ({ embeds: [page], components: [] }));
}

export function submitConfirmView(data: CaseData, role: mediation_role): View {
  const text = role === 'REPORTER'
    ? 'Your assigned mediator will be added to this channel and can read your request and evidence. Nobody else is '
      + 'told, and nothing is shared with the people you named until your mediator has reviewed it with you.'
    : 'Your statement and evidence will be sent to your mediator. The person who requested mediation cannot see them.';
  return {
    embeds: [embed('Ready to submit?', text)],
    components: rows([button(cid('submitYes', data.case.id), 'Yes, submit', ButtonStyle.Success)]),
  };
}

export function closeModal(caseId: string, outcome: string, followUp: string): ModalBuilder {
  const date = textInput('date', TextInputStyle.Short, 10, false);
  if (followUp) date.setValue(followUp);
  return new ModalBuilder()
    .setCustomId(cid('m', caseId, 'close', outcome))
    .setTitle(truncate(`Close as: ${OUTCOME_LABELS[outcome as keyof typeof OUTCOME_LABELS]}`, 45))
    .addLabelComponents(
      new LabelBuilder()
        .setLabel('Reason (kept in the case record)')
        .setDescription('Recorded for mediators. Participants are told the outcome, not this reason.')
        .setTextInputComponent(textInput('text', TextInputStyle.Paragraph, 2000, false)),
      new LabelBuilder()
        .setLabel('Follow-up date (optional)')
        .setDescription('YYYY-MM-DD. TripBot reminds the mediator on that day; it does not assess anyone.')
        .setTextInputComponent(date),
    );
}

export function dateModal(customId: string, title: string): ModalBuilder {
  return new ModalBuilder()
    .setCustomId(customId)
    .setTitle(truncate(title, 45))
    .addLabelComponents(new LabelBuilder()
      .setLabel('Date (YYYY-MM-DD)')
      .setTextInputComponent(textInput('date', TextInputStyle.Short, 10)));
}
