import type {
  mediation_cases, mediation_evidence, mediation_follow_ups, mediation_participants,
} from '@db/tripbot';
import type { CaseData, DashboardRow } from '../../../global/commands/g.mediation';
import * as views from '../../utils/mediationViews';
import { idsOf, textOf } from '../../../vitest/utils/mediationHarness';

const CASE_ID = '00000000-0000-4000-8000-000000000001';
const GUILD = '900000000000000001';
const R = '100000000000000001';
const B = '100000000000000002';
const M = '100000000000000011';

const saved = { primary: env.MEDIATION_PRIMARY_MEDIATOR_ID, others: env.MEDIATION_MEDIATOR_IDS };

beforeEach(() => {
  Object.assign(env, { MEDIATION_PRIMARY_MEDIATOR_ID: M, MEDIATION_MEDIATOR_IDS: [] });
});

afterEach(() => {
  Object.assign(env, { MEDIATION_PRIMARY_MEDIATOR_ID: saved.primary, MEDIATION_MEDIATOR_IDS: saved.others });
});

const participantRow = (overrides: Partial<mediation_participants>): mediation_participants => ({
  id: `p-${overrides.discord_id ?? 'deleted'}`,
  case_id: CASE_ID,
  discord_id: null,
  role: 'RESPONDENT',
  status: 'SUBMITTED',
  channel_id: null,
  message_id: null,
  invited_at: null,
  responded_at: null,
  submitted_at: null,
  withdrawn_at: null,
  created_at: new Date(0),
  ...overrides,
});

function caseData(overrides: Partial<mediation_cases> = {}, participants?: mediation_participants[]): CaseData {
  return {
    case: {
      id: CASE_ID,
      case_number: 7,
      guild_id: GUILD,
      status: 'IN_MEDIATION',
      paused_from: null,
      outcome: null,
      outcome_reason: null,
      reporter_id: R,
      draft_key: null,
      mediator_id: null,
      co_mediator_ids: [],
      channel_id: null,
      info_request: null,
      created_at: new Date(0),
      updated_at: new Date(0),
      submitted_at: new Date(0),
      approved_at: null,
      mediation_started_at: null,
      closed_at: null,
      content_purged_at: null,
      ...overrides,
    },
    participants: participants ?? [
      participantRow({ discord_id: R, role: 'REPORTER' }),
      participantRow({ discord_id: B }),
    ],
  };
}

const evidenceRow = (overrides: Partial<mediation_evidence>): mediation_evidence => ({
  id: 'e1',
  case_id: CASE_ID,
  participant_id: `p-${R}`,
  kind: 'TEXT',
  description: 'Log',
  text: null,
  link: null,
  channel_id: null,
  message_id: null,
  file_name: null,
  content_type: null,
  size_bytes: null,
  removed_at: null,
  created_at: new Date(0),
  ...overrides,
});

const modalJson = (modal: { toJSON: () => unknown }) => JSON.stringify(modal.toJSON());

describe('text helpers', () => {
  it('truncates and pages long text', () => {
    expect(views.truncate('abcdef', 4)).toBe('abc…');
    const long = Array.from({ length: 900 }, (_, index) => `word${index}`).join(' ');
    const embeds = views.pages('Title', long);
    expect(embeds.length).toBeGreaterThan(1);
    expect(embeds[1].data.title).toBe('Title (continued)');
    expect(views.rows([])).toEqual([]);
  });
});

describe('statements', () => {
  it('shows the information request and the reporter\'s edit controls', () => {
    const asking = caseData({ status: 'AWAITING_REPORTER_INFORMATION', info_request: null });
    const reporter = asking.participants[0];
    const view = views.statementView(asking, reporter, null, [], true);
    expect(textOf(view)).toContain('Your mediator asked for more information:');
    expect(textOf(view)).toContain('What happened: *Not written yet*');
    expect(idsOf(view)).not.toContain(views.cid('who', CASE_ID));

    const draft = caseData({ status: 'DRAFT' }, [participantRow({ discord_id: R, role: 'REPORTER' })]);
    const draftView = views.statementView(draft, draft.participants[0], null, [], true);
    expect(textOf(draftView)).toContain('Who is involved: *Not chosen yet*');
    expect(idsOf(draftView)[0]).toBe(views.cid('who', CASE_ID));
  });

  it('describes a respondent statement, editable or submitted', () => {
    const data = caseData({ status: 'AWAITING_RESPONDENT' });
    const respondent = data.participants[1];
    expect(textOf(views.statementView(data, respondent, null, [], true))).toContain('Submit my statement');
    expect(textOf(views.statementView(data, respondent, null, [], false))).toContain('has been submitted to your mediator');
    expect(views.statementText(respondent, [])).toBe(`<@${B}> has not written a statement.`);
    expect(views.submitConfirmView(data, 'RESPONDENT').embeds[0].data.description).toContain('cannot see them');
  });

  it('builds every evidence form', () => {
    expect(modalJson(views.evidenceModal(CASE_ID, 'TEXT'))).toContain('Statement or conversation log');
    const file = modalJson(views.evidenceModal(CASE_ID, 'FILE'));
    expect(file).toContain('"custom_id":"files"');
    expect(file).toContain('"required":false');
    expect(modalJson(views.evidenceModal(CASE_ID, 'LINK'))).toContain('Copy Message Link');
  });

  it('lists evidence with where to find it, and full text for mediators', () => {
    const data = caseData();
    const items = [
      evidenceRow({
        kind: 'FILE', description: 'Screenshot', channel_id: '1', message_id: '2',
      }),
      evidenceRow({
        id: 'e2', kind: 'LINK', description: 'Thread', link: 'https://discord.com/channels/1/2/3',
      }),
      evidenceRow({ id: 'e3', text: 'one\ntwo' }),
    ];
    expect(views.evidenceSummary([], GUILD)).toBe('None added (optional)');
    expect(views.evidenceSummary(items, GUILD)).toContain(`([view](https://discord.com/channels/${GUILD}/1/2))`);
    const full = views.evidenceText(data, items);
    expect(full).toContain(`**Evidence from <@${R}>**`);
    expect(full).toContain('> one\n> two');
    expect(full).not.toContain(`Evidence from <@${B}>`);
    expect(idsOf(views.evidenceView(data, items))).toContain(views.cid('evDel', CASE_ID));
  });
});

describe('documents and forms', () => {
  it('only shows response buttons on a published version, and fills forms with the current text', () => {
    const data = caseData();
    const document = {
      id: 'd1',
      case_id: CASE_ID,
      kind: 'RESOLUTION' as const,
      version: 2,
      status: 'FINAL' as const,
      content: { summary: 'Summary' },
      changed: [],
      message_id: null,
      created_by: null,
      created_at: new Date(0),
      updated_at: new Date(0),
      published_at: null,
      finalized_at: null,
    };
    const [page] = views.documentViews(data, document, [], 2);
    expect(page.components).toEqual([]);
    expect(textOf(page)).not.toContain('Changed since');
    expect(textOf(page)).toContain('Responses so far: 0 of 2');

    const form = modalJson(views.documentModal(CASE_ID, 'RESOLUTION', 1, { follow_up: '2027-01-01', notes: '' }));
    expect(form).toContain('"value":"2027-01-01"');
    expect(form).toContain('Proposed resolution (2/2)');
    expect(modalJson(views.documentModal(CASE_ID, 'INVITATION', 0, {}))).not.toContain('(1/');
    const select = modalJson(views.selectModal('id', 'Title', [{ id: 'who', label: 'Who', options: [{ label: 'A', value: 'a' }] }], {
      label: 'Text', description: 'Description', value: 'Prefilled',
    }));
    expect(select).toContain('"value":"Prefilled"');
    expect(modalJson(views.reasonModal('id', 'Title', 'Label', 'Description', false, 'Current'))).toContain('"value":"Current"');
    expect(modalJson(views.closeModal(CASE_ID, 'UNRESOLVED', ''))).not.toContain('"value"');
    expect(modalJson(views.dateModal('id', 'Pick a date'))).toContain('Date (YYYY-MM-DD)');
  });
});

describe('shared mediation views', () => {
  it('welcomes participants, names the mediator and references the team documents', () => {
    const unassigned = views.sharedWelcome(caseData());
    expect(textOf(unassigned)).toContain('Mediator: not assigned');
    expect(unassigned.content).toBe(`<@${R}> <@${B}>`);
    expect(textOf(views.sharedWelcome(caseData({ mediator_id: M })))).toContain(`Mediator: <@${M}>`);
    expect(views.teamDocumentReference()).toContain('/team terms');
  });

  it('shows records with their acknowledgments', () => {
    const data = caseData();
    const item = {
      id: 'i1',
      case_id: CASE_ID,
      type: 'COMMITMENT' as const,
      content: 'Explain removals.',
      participant_ids: [`p-${B}`],
      position: 1,
      message_id: null,
      created_by: M,
      created_at: new Date(0),
      updated_at: new Date(0),
      removed_at: null,
      acks: [],
    };
    expect(textOf(views.itemView(data, item))).toContain(`Waiting for: <@${B}>`);
    expect(textOf(views.itemView(data, { ...item, participant_ids: ['p-gone'] }))).toContain('[deleted participant]');
    expect(textOf(views.itemView(data, { ...item, removed_at: new Date() }))).toContain('removed by the mediator');
    expect(views.itemsText(data, [{ ...item, type: 'DISPUTED_CLAIM', participant_ids: [] }]))
      .toBe('1. **Disputed claim** Explain removals.');
    expect(views.recordsView(data, []).components).toEqual([]);
  });
});

describe('mediator controls', () => {
  const followUp: mediation_follow_ups = {
    id: 'f1',
    case_id: CASE_ID,
    mediator_id: M,
    due_at: new Date(0),
    status: 'SCHEDULED',
    outcome: null,
    notified_at: null,
    completed_at: null,
    created_at: new Date(0),
  };
  const ops = (data: CaseData, open: mediation_follow_ups | null = null) => idsOf(views.staffPanel(data, open))
    .map(id => id.split('~').slice(3).join('~'));

  it('offers the controls each stage needs', () => {
    expect(ops(caseData({ status: 'AWAITING_REPORTER_INFORMATION' }))).toEqual(
      ['sub', 'ev', 'notes', 'note', 'assign', 'lead', 'decline'],
    );
    expect(ops(caseData({ status: 'AWAITING_RESPONDENT' }))).toContain('invsend');
    expect(ops(caseData({ status: 'READY_FOR_MEDIATION' }))).toContain('start');
    expect(ops(caseData({ status: 'PAUSED' }))).toContain('resume');
    expect(ops(caseData({ status: 'IN_MEDIATION' }))).toContain('pause');
    expect(ops(caseData({ status: 'CLOSED' }))).toEqual(['sub', 'ev', 'notes', 'note', '']);
    expect(ops(caseData({ status: 'CLOSED' }), followUp)).toContain('fu~RESCHEDULED');
  });

  it('summarizes the case for the mediator', () => {
    const empty = views.staffPanel(caseData({ channel_id: 'shared', outcome: 'UNRESOLVED' }, []), followUp);
    const text = textOf(empty);
    expect(text).toContain('Mediator: Unassigned');
    expect(text).toContain('Participants: None');
    expect(text).toContain('Shared channel: <#shared>');
    expect(text).toContain('Outcome: Unresolved');
    expect(text).toContain('Follow-up: <t:0:D>');
  });
});

describe('dashboards and summaries', () => {
  it('lists cases for mediators and for a participant', () => {
    const data = caseData({ outcome: 'RESOLVED', status: 'CLOSED' });
    const row: DashboardRow = { ...data, group: 'closed', followUpDue: false };
    const dashboard = textOf(views.staffDashboard([row], 0, ''));
    expect(dashboard).toContain('mediator unassigned');
    expect(dashboard).toContain(`<@${R}>, <@${B}>`);
    expect(textOf(views.staffDashboard([], 3, ''))).toContain('No cases match.');
    expect(textOf(views.personalDashboard([data], M))).not.toContain('you requested it');
    expect(textOf(views.personalDashboard([data], B))).toContain('you were named (submitted)');
  });

  it('shows a participant their own part of a case', () => {
    const open = caseData({ status: 'AWAITING_RESPONDENT' });
    const summary = views.participantSummary(open, open.participants[1]);
    expect(textOf(summary)).toContain('**Your part:** you were invited (submitted)');
    expect(textOf(summary)).not.toContain('Outcome');
    expect(textOf(summary)).not.toContain('private channel');
    expect(summary.components).toEqual([]);
    expect(textOf(views.closedView(caseData({ status: 'CLOSED' })))).toContain('This case is closed: **Unresolved**');
    expect(idsOf(views.panelView())).toEqual(['med~start']);
  });
});
