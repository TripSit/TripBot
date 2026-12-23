/* eslint-disable @typescript-eslint/no-explicit-any */
import { randomUUID } from 'node:crypto';
import { dbMock } from './mockDb';

/*
 * An in-memory stand-in for the team mediation tables, bound to the global `db` mock. It implements the part of the
 * Prisma API the mediation code uses, with the schema's defaults, unique keys and cascades, so workflow tests run the
 * real queries end to end: compare-and-set updates, duplicate-key races, relation filters and ordering.
 */

type Row = Record<string, any>;

export const MEDIATION_TABLES = [
  'mediation_cases',
  'mediation_participants',
  'mediation_statements',
  'mediation_evidence',
  'mediation_items',
  'mediation_item_acks',
  'mediation_documents',
  'mediation_responses',
  'mediation_notes',
  'mediation_events',
  'mediation_follow_ups',
] as const;

export type MediationTable = typeof MEDIATION_TABLES[number];
export type FakeTables = Record<MediationTable, Row[]>;

const now = () => new Date();

const DEFAULTS: Record<MediationTable, () => Row> = {
  mediation_cases: () => ({
    status: 'DRAFT',
    paused_from: null,
    outcome: null,
    outcome_reason: null,
    reporter_id: null,
    draft_key: null,
    mediator_id: null,
    co_mediator_ids: [],
    channel_id: null,
    info_request: null,
    created_at: now(),
    updated_at: now(),
    submitted_at: null,
    approved_at: null,
    mediation_started_at: null,
    closed_at: null,
    content_purged_at: null,
  }),
  mediation_participants: () => ({
    discord_id: null,
    status: 'PENDING',
    channel_id: null,
    message_id: null,
    invited_at: null,
    responded_at: null,
    submitted_at: null,
    withdrawn_at: null,
    created_at: now(),
  }),
  mediation_statements: () => ({
    account: null,
    impact: null,
    corrections: null,
    context: null,
    concerns: null,
    desired_resolution: null,
    confirmed_at: null,
    created_at: now(),
    updated_at: now(),
  }),
  mediation_evidence: () => ({
    text: null,
    link: null,
    channel_id: null,
    message_id: null,
    file_name: null,
    content_type: null,
    size_bytes: null,
    removed_at: null,
    created_at: now(),
  }),
  mediation_items: () => ({
    participant_ids: [],
    message_id: null,
    created_by: null,
    created_at: now(),
    updated_at: now(),
    removed_at: null,
  }),
  mediation_item_acks: () => ({ created_at: now() }),
  mediation_documents: () => ({
    status: 'DRAFT',
    changed: [],
    message_id: null,
    created_by: null,
    created_at: now(),
    updated_at: now(),
    published_at: null,
    finalized_at: null,
  }),
  mediation_responses: () => ({ note: null, created_at: now(), updated_at: now() }),
  mediation_notes: () => ({ author_id: null, created_at: now() }),
  mediation_events: () => ({
    actor_id: null, from_status: null, to_status: null, metadata: null, created_at: now(),
  }),
  mediation_follow_ups: () => ({
    mediator_id: null, status: 'SCHEDULED', outcome: null, notified_at: null, completed_at: null, created_at: now(),
  }),
};

const UNIQUE: Record<MediationTable, string[][]> = {
  mediation_cases: [['id'], ['case_number'], ['draft_key'], ['channel_id']],
  mediation_participants: [['id'], ['case_id', 'discord_id'], ['channel_id']],
  mediation_statements: [['id'], ['participant_id', 'version']],
  mediation_evidence: [['id']],
  mediation_items: [['id']],
  mediation_item_acks: [['id'], ['item_id', 'participant_id']],
  mediation_documents: [['id'], ['case_id', 'kind', 'version']],
  mediation_responses: [['id'], ['document_id', 'participant_id']],
  mediation_notes: [['id']],
  mediation_events: [['id']],
  mediation_follow_ups: [['id']],
};

const HAS_UPDATED_AT = new Set<MediationTable>([
  'mediation_cases', 'mediation_statements', 'mediation_items', 'mediation_documents', 'mediation_responses',
]);

/** Relation filters used in `where`, such as `{ participant: { discord_id } }`. */
const RELATIONS: Record<string, { table: MediationTable; key: string }> = {
  participant: { table: 'mediation_participants', key: 'participant_id' },
};

const CASCADES: Partial<Record<MediationTable, Array<[MediationTable, string]>>> = {
  mediation_cases: MEDIATION_TABLES.filter(table => table !== 'mediation_cases' && table !== 'mediation_item_acks')
    .map(table => [table, 'case_id'] as [MediationTable, string]),
  mediation_participants: [
    ['mediation_statements', 'participant_id'],
    ['mediation_evidence', 'participant_id'],
    ['mediation_responses', 'participant_id'],
    ['mediation_item_acks', 'participant_id'],
  ],
  mediation_items: [['mediation_item_acks', 'item_id']],
  mediation_documents: [['mediation_responses', 'document_id']],
};

const OPERATORS = new Set(['in', 'not', 'lt', 'lte', 'gt', 'gte', 'equals']);

const comparable = (value: unknown): unknown => (value instanceof Date ? value.getTime() : value ?? null);
const isPlainObject = (value: unknown): value is Row => typeof value === 'object' && value !== null
  && !Array.isArray(value) && !(value instanceof Date);

function matchesValue(actual: unknown, condition: unknown): boolean {
  if (!isPlainObject(condition)) return comparable(actual) === comparable(condition);
  return Object.entries(condition).every(([operator, expected]) => {
    const value = comparable(actual) as any;
    const target = comparable(expected) as any;
    switch (operator) {
      case 'in': return (expected as unknown[]).some(entry => comparable(entry) === value);
      case 'not': return !matchesValue(actual, expected);
      case 'lt': return value !== null && value < target;
      case 'lte': return value !== null && value <= target;
      case 'gt': return value !== null && value > target;
      case 'gte': return value !== null && value >= target;
      default: return value === target;
    }
  });
}

export function createFakeMediationDb() {
  const tables = Object.fromEntries(MEDIATION_TABLES.map(table => [table, [] as Row[]])) as FakeTables;
  let caseNumber = 0;
  /** Set to make the next matching operation fail, to test error handling: `failNext.set('mediation_notes.create', error)`. */
  const failNext = new Map<string, Error>();

  function matches(table: MediationTable, row: Row, where?: Row): boolean {
    if (!where) return true;
    return Object.entries(where).every(([key, condition]) => {
      if (condition === undefined) return true;
      if (key === 'OR') return (condition as Row[]).some(entry => matches(table, row, entry));
      const relation = RELATIONS[key];
      if (relation && !(key in row)) {
        const parent = tables[relation.table].find(entry => entry.id === row[relation.key]);
        return parent !== undefined && matches(relation.table, parent, condition);
      }
      // A compound unique key such as { document_id_participant_id: { document_id, participant_id } }
      if (isPlainObject(condition) && !Object.keys(condition).some(name => OPERATORS.has(name)) && !(key in row)) {
        return matches(table, row, condition);
      }
      return matchesValue(row[key], condition);
    });
  }

  function sorted(rows: Row[], orderBy?: Row | Row[]): Row[] {
    const orders = (Array.isArray(orderBy) ? orderBy : [orderBy]).filter(Boolean) as Row[];
    return [...rows].sort((a, b) => {
      for (const order of orders) { // eslint-disable-line no-restricted-syntax
        const [[field, direction]] = Object.entries(order);
        const left = comparable(a[field]) as any;
        const right = comparable(b[field]) as any;
        if (left !== right) return (left < right ? -1 : 1) * (direction === 'desc' ? -1 : 1);
      }
      return 0;
    });
  }

  const copy = (row: Row | undefined | null) => (row ? structuredClone(row) : null);
  const defined = (data: Row) => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));

  function checkUnique(table: MediationTable, row: Row): void {
    UNIQUE[table].forEach(fields => {
      if (fields.some(field => row[field] === null || row[field] === undefined)) return;
      const clash = tables[table].some(other => other !== row && fields.every(field => other[field] === row[field]));
      if (clash) throw Object.assign(new Error(`Unique constraint failed on ${fields.join(', ')}`), { code: 'P2002' });
    });
  }

  function failIf(table: MediationTable, method: string): void {
    const error = failNext.get(`${table}.${method}`);
    if (error) {
      failNext.delete(`${table}.${method}`);
      throw error;
    }
  }

  function insert(table: MediationTable, data: Row): Row {
    const row: Row = { id: randomUUID(), ...DEFAULTS[table](), ...defined(data) };
    if (table === 'mediation_cases' && data.case_number === undefined) {
      caseNumber += 1;
      row.case_number = caseNumber;
    }
    checkUnique(table, row);
    tables[table].push(row);
    return row;
  }

  function apply(table: MediationTable, row: Row, data: Row): void {
    const before = { ...row };
    const touched = HAS_UPDATED_AT.has(table) && data.updated_at === undefined ? { updated_at: now() } : {};
    Object.assign(row, defined(data), touched);
    try {
      checkUnique(table, row);
    } catch (error) {
      Object.keys(row).forEach(key => delete row[key]); // eslint-disable-line no-param-reassign
      Object.assign(row, before);
      throw error;
    }
  }

  function remove(table: MediationTable, rows: Row[]): void {
    const ids = new Set(rows.map(row => row.id));
    tables[table] = tables[table].filter(row => !ids.has(row.id));
    (CASCADES[table] ?? []).forEach(([child, key]) => {
      remove(child, tables[child].filter(row => ids.has(row[key])));
    });
  }

  function bind(table: MediationTable): void {
    const model = (dbMock as any)[table];
    const find = (where?: Row) => tables[table].filter(row => matches(table, row, where));
    model.findUnique.mockImplementation(async ({ where }: Row) => copy(find(where)[0]));
    model.findUniqueOrThrow.mockImplementation(async ({ where }: Row) => {
      const row = find(where)[0];
      if (!row) throw Object.assign(new Error('No record found'), { code: 'P2025' });
      return copy(row);
    });
    model.findFirst.mockImplementation(async ({ where, orderBy }: Row = {}) => copy(sorted(find(where), orderBy)[0]));
    model.findMany.mockImplementation(async ({ where, orderBy }: Row = {}) => sorted(find(where), orderBy).map(copy));
    model.count.mockImplementation(async ({ where }: Row = {}) => find(where).length);
    model.create.mockImplementation(async ({ data }: Row) => {
      failIf(table, 'create');
      return copy(insert(table, data));
    });
    model.createMany.mockImplementation(async ({ data, skipDuplicates }: Row) => {
      let count = 0;
      (data as Row[]).forEach(entry => {
        try {
          insert(table, entry);
          count += 1;
        } catch (error) {
          if (!skipDuplicates) throw error;
        }
      });
      return { count };
    });
    model.update.mockImplementation(async ({ where, data }: Row) => {
      failIf(table, 'update');
      const row = find(where)[0];
      if (!row) throw Object.assign(new Error('Record to update not found'), { code: 'P2025' });
      apply(table, row, data);
      return copy(row);
    });
    model.updateMany.mockImplementation(async ({ where, data }: Row) => {
      failIf(table, 'updateMany');
      const rows = find(where);
      rows.forEach(row => apply(table, row, data));
      return { count: rows.length };
    });
    model.upsert.mockImplementation(async ({ where, create, update }: Row) => {
      const row = find(where)[0];
      if (!row) return copy(insert(table, create));
      apply(table, row, update);
      return copy(row);
    });
    model.delete.mockImplementation(async ({ where }: Row) => {
      const row = find(where)[0];
      if (!row) throw Object.assign(new Error('Record to delete does not exist'), { code: 'P2025' });
      remove(table, [row]);
      return copy(row);
    });
    model.deleteMany.mockImplementation(async ({ where }: Row = {}) => {
      const rows = find(where);
      remove(table, rows);
      return { count: rows.length };
    });
  }

  MEDIATION_TABLES.forEach(bind);
  dbMock.$transaction.mockImplementation((async (argument: unknown) => (typeof argument === 'function'
    ? argument(dbMock)
    : Promise.all(argument as Promise<unknown>[]))) as never);
  // The only raw statement mediation runs: removing a co-mediator's ID from every case.
  dbMock.$executeRaw.mockImplementation((async (_strings: TemplateStringsArray, discordId: string) => {
    const affected = tables.mediation_cases.filter(row => row.co_mediator_ids.includes(discordId));
    affected.forEach(row => {
      row.co_mediator_ids = row.co_mediator_ids.filter((id: string) => id !== discordId); // eslint-disable-line no-param-reassign
    });
    return affected.length;
  }) as never);

  return { tables, failNext };
}

export type FakeMediationDb = ReturnType<typeof createFakeMediationDb>;
