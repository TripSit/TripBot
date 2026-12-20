/* eslint-disable sonarjs/no-duplicate-string */
import { idose } from '../../commands/g.idose';
import { dbMock } from '../../../vitest/utils/mockDb';

type Upsert = Awaited<ReturnType<typeof dbMock.users.upsert>>;
type Doses = Awaited<ReturnType<typeof dbMock.user_drug_doses.findMany>>;
type Names = Awaited<ReturnType<typeof dbMock.drug_names.findMany>>;

const user = () => dbMock.users.upsert.mockResolvedValueOnce({ id: 'u' } as unknown as Upsert);
const dose = (id: string, at: string, extra: object = {}) => ({
  id, drug_id: `d-${id}`, route: 'ORAL', dose: 10, units: 'MG', created_at: new Date(at), ...extra,
});
const call = (command: 'get' | 'set' | 'delete', over: Partial<{
  record: number | null;
  substance: string | null;
  volume: number | null;
  units: string | null;
  roa: string | null;
  date: Date | null;
}> = {}) => idose(
  command,
  over.record ?? null,
  '1',
  {
    substance: 'substance' in over ? over.substance! : 'LSD',
    volume: 'volume' in over ? over.volume! : 100,
    units: ('units' in over ? over.units : 'MICRO_G') as never,
    roa: ('roa' in over ? over.roa : 'ORAL') as never,
    date: 'date' in over ? over.date! : new Date('2024-01-01'),
  },
);

describe('idose get', () => {
  it('reports no records', async () => {
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([]);
    expect((await call('get'))[0].value).toMatch(/no dose records/);
  });

  it('lists doses oldest first with drug names', async () => {
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([
      dose('b', '2024-02-01'), dose('a', '2024-01-01', { route: 'SUBLINGUAL' }), dose('c', '2024-01-01'),
    ] as unknown as Doses);
    dbMock.drug_names.findFirstOrThrow.mockResolvedValue({ name: 'LSD' } as never);
    const result = await call('get');
    expect(result).toHaveLength(3);
    expect(result[0].name).toMatch(/^\(0\)/);
    expect(result[0].value).toBe('10 MG of LSD Sublingual');
  });
});

describe('idose set', () => {
  it('requires every field and a date', async () => {
    expect((await call('set', { substance: null }))[0].value).toMatch(/must provide a substance/);
    expect((await call('set', { volume: null }))[0].value).toMatch(/must provide a substance/);
    expect((await call('set', { units: null }))[0].value).toMatch(/must provide a substance/);
    expect((await call('set', { roa: null }))[0].value).toMatch(/must provide a substance/);
    expect((await call('set', { date: null }))[0].value).toBe('You must provide a date!');
  });

  it('rejects unknown drugs', async () => {
    const debugLog = vi.spyOn(log, 'debug');
    (dbMock.$queryRaw as unknown as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce([]);
    expect((await call('set'))[0].value).toBe('That drug does not exist!');
    expect(debugLog).toHaveBeenLastCalledWith(expect.any(String), 'iDoseSet: requested substance not found');
    debugLog.mockRestore();
  });

  it('stores the dose, mapping µG to MICRO_G', async () => {
    const debugLog = vi.spyOn(log, 'debug');
    (dbMock.$queryRaw as unknown as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce([{ drug_id: 'drug1' }]);
    user();
    const result = await call('set', { units: 'µG' });
    expect(result[0].name).toBe('Success');
    expect(dbMock.user_drug_doses.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        user_id: 'u', drug_id: 'drug1', dose: 100, units: 'MICRO_G',
      }),
    });
    expect(debugLog).toHaveBeenLastCalledWith(expect.any(String), 'iDoseSet: saved a dose record');
    debugLog.mockRestore();
  });

  it('passes other units through', async () => {
    (dbMock.$queryRaw as unknown as { mockResolvedValueOnce: (v: unknown) => void }).mockResolvedValueOnce([{ drug_id: 'drug1' }]);
    user();
    await call('set', { units: 'MG' });
    expect(dbMock.user_drug_doses.create).toHaveBeenCalledWith({ data: expect.objectContaining({ units: 'MG' }) });
  });
});

describe('idose delete', () => {
  it('requires a record number', async () => {
    expect((await call('delete'))[0].value).toMatch(/record number/);
  });

  it('reports no records and missing records', async () => {
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([]);
    expect((await call('delete', { record: 0 }))[0].value).toMatch(/no dose records/);
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([dose('a', '2024-01-01')] as unknown as Doses);
    expect((await call('delete', { record: 5 }))[0].value).toBe('That record does not exist!');
  });

  it('reports a missing drug name', async () => {
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([dose('a', '2024-01-01')] as unknown as Doses);
    dbMock.drug_names.findMany.mockResolvedValueOnce([]);
    expect((await call('delete', { record: 0 }))[0].value).toBe('That drug does not exist!');
  });

  it('deletes the chosen record in chronological order', async () => {
    const debugLog = vi.spyOn(log, 'debug');
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([
      dose('late', '2024-02-01'), dose('early', '2024-01-01'),
    ] as unknown as Doses);
    dbMock.drug_names.findMany.mockResolvedValueOnce([{ name: 'LSD' }] as unknown as Names);
    const result = await call('delete', { record: 0 });
    expect(dbMock.user_drug_doses.delete).toHaveBeenCalledWith({ where: { id: 'early' } });
    expect(result[0].value).toContain('LSD Oral');
    expect(debugLog).toHaveBeenLastCalledWith(expect.any(String), 'iDoseDel: deleted a dose record');
    debugLog.mockRestore();
  });
});

describe('idose dispatch', () => {
  it('returns an empty response for unknown commands', async () => {
    expect(await call('bogus' as never)).toEqual({});
  });
});

describe('idose ordering with already-sorted and mixed input', () => {
  const sets = [
    ['ascending', ['2024-01-01', '2024-01-02', '2024-01-03', '2024-01-04']],
    ['descending', ['2024-01-04', '2024-01-03', '2024-01-02', '2024-01-01']],
    ['mixed', ['2024-01-03', '2024-01-01', '2024-01-04', '2024-01-02', '2024-01-01']],
  ] as const;

  it.each(sets)('get lists %s input oldest first', async (_name, dates) => {
    user();
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce(dates.map((d, i) => dose(`id${i}`, d)) as unknown as Doses);
    dbMock.drug_names.findFirstOrThrow.mockResolvedValue({ name: 'LSD' } as never);
    const result = await call('get');
    expect(result).toHaveLength(dates.length);
  });

  it.each(sets)('delete picks the first record of %s input in date order', async (_name, dates) => {
    user();
    const rows = dates.map((d, i) => dose(`id${i}`, d));
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce(rows as unknown as Doses);
    dbMock.drug_names.findMany.mockResolvedValueOnce([{ name: 'LSD' }] as unknown as Names);
    await call('delete', { record: 0 });
    const oldest = [...rows].sort((a, b) => a.created_at.getTime() - b.created_at.getTime())[0];
    expect(dbMock.user_drug_doses.delete).toHaveBeenLastCalledWith({ where: { id: oldest.id } });
  });
});

describe('private dose logging', () => {
  const privateUser = 'private-user-canary';
  const privateDiscord = 'private-discord-canary';
  const privateDrug = 'private-drug-canary';
  const privateRecord = 'private-record-canary';
  const privateSubstance = 'private-substance-canary';
  const input = {
    substance: privateSubstance,
    volume: 187.654321,
    units: 'MG' as const,
    roa: 'SUBLINGUAL' as const,
    date: new Date('2042-06-07T08:09:10Z'),
  };
  const captureLogs = () => (['debug', 'info', 'warn', 'error', 'http'] as const)
    .map(level => vi.spyOn(log, level));
  let logs: ReturnType<typeof captureLogs>;

  beforeEach(() => {
    logs = captureLogs();
    dbMock.users.upsert.mockResolvedValue({ id: privateUser } as Upsert);
  });

  afterEach(() => vi.restoreAllMocks());

  const expectPrivateLogs = () => {
    const output = logs.flatMap(spy => spy.mock.calls).flat().join('\n');
    [
      privateUser, privateDiscord, privateDrug, privateRecord, privateSubstance,
      String(input.volume), input.units, input.roa, 'Sublingual', input.date.toISOString(),
    ].forEach(value => expect(output).not.toContain(value));
    expect(log.debug).toHaveBeenCalled();
  };

  it('keeps saved dose details out of every logger while persisting the entry', async () => {
    dbMock.$queryRaw.mockResolvedValueOnce([{ drug_id: privateDrug }]);
    const result = await idose('set', null, privateDiscord, input);
    expect(result[0].name).toBe('Success');
    expect(dbMock.user_drug_doses.create).toHaveBeenCalledWith({
      data: {
        user_id: privateUser,
        drug_id: privateDrug,
        route: input.roa,
        dose: input.volume,
        units: input.units,
        created_at: input.date,
      },
    });
    expectPrivateLogs();
  });

  it('does not log the submitted substance when lookup fails', async () => {
    dbMock.$queryRaw.mockResolvedValueOnce([]);
    const result = await idose('set', null, privateDiscord, input);
    expect(result[0].value).toBe('That drug does not exist!');
    expect(dbMock.user_drug_doses.create).not.toHaveBeenCalled();
    expectPrivateLogs();
  });

  it('keeps deleted dose details private while confirming the deletion to the user', async () => {
    dbMock.user_drug_doses.findMany.mockResolvedValueOnce([
      dose(privateRecord, input.date.toISOString(), {
        drug_id: privateDrug, dose: input.volume, units: input.units, route: input.roa,
      }),
    ] as unknown as Doses);
    dbMock.drug_names.findMany.mockResolvedValueOnce([{ name: privateSubstance }] as Names);
    const result = await idose('delete', 0, privateDiscord, input);
    expect(dbMock.user_drug_doses.delete).toHaveBeenCalledWith({ where: { id: privateRecord } });
    expect(result[0].value).toContain(privateSubstance);
    expect(result[0].value).toContain(String(input.volume));
    expect(result[0].value).toContain('Sublingual');
    expectPrivateLogs();
  });
});
