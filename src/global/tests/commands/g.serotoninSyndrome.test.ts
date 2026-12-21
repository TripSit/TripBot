import serotoninSyndromeDefault, { serotoninSyndrome } from '../../commands/g.serotoninSyndrome';

describe('serotoninSyndrome', () => {
  it('returns the team-written symptom lists and treatment text', () => {
    const info = serotoninSyndrome();
    expect(info.title).toBe('Symptoms of Serotonin Syndrome');
    expect(info.mild).toHaveLength(11);
    expect(info.mild[0]).toBe('Agitation/restlessness');
    expect(info.severe).toEqual([
      'Fever above 41.1C or 106F', 'Tremors', 'Seizures', 'Irregular heartbeat', 'Loss of consciousness',
    ]);
    expect(info.treatment).toMatch(/^Treatment for SS is largely symptom management\./);
    expect(info.treatment).toMatch(/nurse line or poison control for concrete medical advice\.$/);
    expect(serotoninSyndromeDefault).toBe(serotoninSyndrome);
  });
});
