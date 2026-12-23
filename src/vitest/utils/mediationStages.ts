import { daysFromNow, Harness, USERS } from './mediationHarness';

/*
 * Moves a team mediation case through the real handlers to a given stage, as the people involved would, so each test
 * can start where it needs to. Each stage checks that the case got there, so a broken step fails loudly at its source.
 */

const { reporter: R, primary: M } = USERS;

export const ACCOUNT = 'They removed my posts without telling me.';
export const NOTE = 'Private: check the March thread first.';

export const cid = (...parts: Array<string | number>): string => ['med', ...parts].join('~');
export const staffId = (caseId: string, op: string, ...args: string[]): string => cid('m', caseId, op, ...args);

function expectStatus(h: Harness, status: string, index = 0): void {
  const actual = h.caseRow(index)?.status;
  if (actual !== status) throw new Error(`Expected the case to be ${status}, but it is ${actual}`);
}

/** The reporter's draft: respondents named and every required field written. */
export async function drafted(h: Harness, respondents: string[] = [USERS.blake]): Promise<string> {
  await h.button(R, 'med~start');
  const caseId = h.caseId();
  await h.pickUsers(R, cid('who', caseId), respondents);
  await h.modal(R, cid('field', caseId, 'account'), { value: ACCOUNT });
  await h.modal(R, cid('field', caseId, 'impact'), { value: 'I felt left out of the team.' });
  await h.modal(R, cid('field', caseId, 'desired_resolution'), { value: 'Talk it through.' });
  return caseId;
}

export async function submitted(h: Harness, respondents?: string[]): Promise<string> {
  const caseId = await drafted(h, respondents);
  await h.button(R, cid('submitYes', caseId));
  expectStatus(h, 'AWAITING_MEDIATOR_REVIEW');
  return caseId;
}

export async function approved(h: Harness, respondents?: string[]): Promise<string> {
  const caseId = await submitted(h, respondents);
  await h.button(M, staffId(caseId, 'approve'));
  expectStatus(h, 'AWAITING_RESPONDENT');
  return caseId;
}

/** The invitation summary written, shown to and confirmed by the reporter, and the invitations sent. */
export async function invited(h: Harness, respondents?: string[]): Promise<string> {
  const caseId = await approved(h, respondents);
  await h.modal(M, staffId(caseId, 'doc', 'INVITATION', '0'), { concerns: 'Posts were removed without explanation.' });
  await h.button(M, staffId(caseId, 'invpub'));
  const summary = h.store.tables.mediation_documents.find(row => row.kind === 'INVITATION');
  await h.button(R, cid('resp', caseId, summary?.id, 'A'));
  await h.button(M, staffId(caseId, 'invsend'));
  return caseId;
}

/** A respondent accepts the invitation, writes their statement and submits it. */
export async function respondentSubmits(h: Harness, caseId: string, userId: string): Promise<void> {
  await h.button(userId, cid('accept', caseId));
  await h.modal(userId, cid('field', caseId, 'account'), { value: 'I removed posts that broke the rules.' });
  await h.modal(userId, cid('field', caseId, 'desired_resolution'), { value: 'Agree on how removals are explained.' });
  await h.button(userId, cid('submitYes', caseId));
}

export async function ready(h: Harness, respondents: string[] = [USERS.blake]): Promise<string> {
  const caseId = await invited(h, respondents);
  for (const userId of respondents) await respondentSubmits(h, caseId, userId); // eslint-disable-line no-restricted-syntax, no-await-in-loop, max-len
  expectStatus(h, 'READY_FOR_MEDIATION');
  return caseId;
}

export const OVERVIEW_PARTS: Array<Record<string, string>> = [
  {
    background: 'A disagreement about removed posts.',
    agreed_facts: 'Posts were removed on 1 March.',
    disputed_claims: 'Whether a warning was given.',
    concerns: 'Feeling excluded; rules being ignored.',
    desired_outcomes: 'Clear expectations.',
  },
  { questions: 'How should removals be explained?', common_ground: 'Both want a friendly team.' },
];

/** The overview written and shared privately with each participant for review. */
export async function overviewShared(h: Harness, respondents?: string[]): Promise<string> {
  const caseId = await ready(h, respondents);
  await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '0'), OVERVIEW_PARTS[0]);
  await h.modal(M, staffId(caseId, 'doc', 'OVERVIEW', '1'), OVERVIEW_PARTS[1]);
  await h.button(M, staffId(caseId, 'ovpub'));
  return caseId;
}

export async function sharedStarted(h: Harness, respondents?: string[]): Promise<string> {
  const caseId = await overviewShared(h, respondents);
  await h.button(M, staffId(caseId, 'start'));
  expectStatus(h, 'IN_MEDIATION');
  return caseId;
}

export const RESOLUTION_PARTS = (followUp = daysFromNow(30)): Array<Record<string, string>> => [
  {
    summary: 'A misunderstanding about removals.',
    agreements: 'Posts were removed on 1 March.',
    addressed: '',
    commitments: 'Blake explains removals in the thread.',
    disagreements: '',
  },
  { expectations: 'Talk to each other first.', notes: '', follow_up: followUp },
];

/** A resolution drafted and published in the shared channel. */
export async function resolutionPublished(h: Harness, followUp?: string): Promise<string> {
  const caseId = await sharedStarted(h);
  const [first, second] = RESOLUTION_PARTS(followUp);
  await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '0'), first);
  await h.modal(M, staffId(caseId, 'doc', 'RESOLUTION', '1'), second);
  await h.button(M, staffId(caseId, 'respub'));
  expectStatus(h, 'AWAITING_RESOLUTION_RESPONSES');
  return caseId;
}

/** The current resolution version's id. */
export const currentResolution = (h: Harness): string | undefined => h.store.tables.mediation_documents
  .filter(row => row.kind === 'RESOLUTION' && row.status === 'PUBLISHED')
  .sort((a, b) => b.version - a.version)[0]?.id;
