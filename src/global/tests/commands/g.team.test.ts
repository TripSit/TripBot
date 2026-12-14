import { acceptTeamDocument, getTeamAcceptance } from '../../commands/g.team';
import { TEAM_DOCUMENTS } from '../../utils/teamDocuments';
import { dbMock } from '../../../vitest/utils/mockDb';

const record = {
  id: 'r1',
  discord_id: '1',
  document_type: 'TERMS',
  document_version: '1.0',
  accepted_at: new Date('2026-12-13T00:00:00Z'),
} as const;
const key = { discord_id: '1', document_type: 'TERMS', document_version: TEAM_DOCUMENTS.TERMS.version };

describe('getTeamAcceptance', () => {
  it('looks up the acceptance of the current version only', async () => {
    dbMock.team_document_acceptances.findUnique.mockResolvedValueOnce(record);
    expect(await getTeamAcceptance('1', 'TERMS')).toBe(record);
    expect(dbMock.team_document_acceptances.findUnique).toHaveBeenCalledWith({
      where: { discord_id_document_type_document_version: key },
    });
  });

  it('returns null when the current version has not been accepted', async () => {
    dbMock.team_document_acceptances.findUnique.mockResolvedValueOnce(null);
    expect(await getTeamAcceptance('1', 'AGREEMENT')).toBeNull();
  });
});

describe('acceptTeamDocument', () => {
  it('inserts without overwriting and returns the stored record', async () => {
    dbMock.team_document_acceptances.createMany.mockResolvedValueOnce({ count: 0 });
    dbMock.team_document_acceptances.findUniqueOrThrow.mockResolvedValueOnce(record);
    expect(await acceptTeamDocument('1', 'TERMS', '1.0')).toEqual({ status: 'accepted', acceptance: record });
    expect(dbMock.team_document_acceptances.createMany).toHaveBeenCalledWith({ data: [key], skipDuplicates: true });
    expect(dbMock.team_document_acceptances.upsert).not.toHaveBeenCalled();
    expect(dbMock.team_document_acceptances.update).not.toHaveBeenCalled();
  });

  it('refuses a version that is not the current one', async () => {
    expect(await acceptTeamDocument('1', 'TERMS', '0.9')).toEqual({
      status: 'outdated', currentVersion: TEAM_DOCUMENTS.TERMS.version,
    });
    expect(dbMock.team_document_acceptances.createMany).not.toHaveBeenCalled();
  });

  it('lets database failures reach the caller instead of reporting success', async () => {
    dbMock.team_document_acceptances.createMany.mockRejectedValueOnce(new Error('database down'));
    await expect(acceptTeamDocument('1', 'TERMS', '1.0')).rejects.toThrow('database down');
  });
});
