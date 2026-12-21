/* eslint-disable sonarjs/no-duplicate-string */
import combinedDb from '../../../../assets/data/combinedDB.json';
import { CbSubstance } from '../../@types/combined';
import {
  DOSE_ROUTES,
  DOSE_UNITS,
  doseUnitShort,
  parseDoseRoute,
  parseDoseUnit,
  substanceRoutes,
  substanceUnits,
  suggestDoseRoutes,
  suggestDoseUnits,
} from '../../utils/doseOptions';

const cache = combinedDb as CbSubstance[];

// A made-up substance, so the tests don't depend on the real drug data changing
const canary: CbSubstance = {
  url: 'https://example.invalid/dose-canary',
  name: 'dosecanary',
  aliases: ['canaryalias'],
  roas: [
    { name: 'Sublingual', dosage: [{ name: 'Common' as never, value: '15-75 µg' }] },
    {
      name: 'Oral(Pure)',
      dosage: [{ name: 'Common' as never, value: '1-2 g' }, { name: 'Light' as never, value: '0.5 mg/kg' }],
    },
    // The data has a few doses without a value
    {
      name: 'Smoked',
      dosage: [{ name: 'Common' as never, value: 'a pinch' }, { name: 'Heavy' as never, value: null as never }],
    },
    { name: 'Vapourized' },
    { name: 'Fresh', dosage: [{ name: 'Common' as never, value: '10 ml' }] },
  ],
};
const bare: CbSubstance = { url: 'https://example.invalid/bare', name: 'barecanary' };

let original: CbSubstance[];
beforeAll(() => {
  original = cache.slice();
  cache.push(canary, bare);
});
afterAll(() => {
  cache.splice(0, cache.length, ...original);
});

describe('parseDoseRoute', () => {
  it.each([
    ['ORAL', 'ORAL'],
    [' oral ', 'ORAL'],
    ['Insufflated (Snorted)', 'INSUFFLATED'],
    ['Smoked', 'INHALED'],
    ['Oral(Pure)', 'ORAL'],
    ['subcutanious', 'SUBCUTANIOUS'],
  ])('reads %s as %s', (input, expected) => {
    expect(parseDoseRoute(input)).toBe(expected);
  });

  it.each([null, '', '  ', 'by osmosis', 'Fresh'])('rejects %j', input => {
    expect(parseDoseRoute(input)).toBeNull();
  });
});

describe('parseDoseUnit', () => {
  it.each([
    ['MG', 'MG'],
    ['mcg', 'MICRO_G'],
    ['µG', 'MICRO_G'],
    ['ug', 'MICRO_G'],
    ['MICRO_G', 'MICRO_G'],
    ['g (grams)', 'G'],
    ['fl oz', 'FLOZ'],
    ['mL', 'ML'],
  ])('reads %s as %s', (input, expected) => {
    expect(parseDoseUnit(input)).toBe(expected);
  });

  it.each([null, '', 'tabs', 'kg'])('rejects %j', input => {
    expect(parseDoseUnit(input)).toBeNull();
  });
});

describe('doseUnitShort', () => {
  it('shows the short form of every unit', () => {
    expect(DOSE_UNITS.map(unit => doseUnitShort(unit.value))).toEqual(['mg', 'µg', 'g', 'mL', 'oz', 'fl oz']);
    expect(doseUnitShort('NOPE' as never)).toBe('NOPE');
  });
});

describe('substanceRoutes', () => {
  it('maps the data routes in order, merging duplicates and skipping preparations', () => {
    expect(substanceRoutes('DoseCanary')).toEqual(['SUBLINGUAL', 'ORAL', 'INHALED']);
    expect(substanceRoutes('canaryalias')).toEqual(['SUBLINGUAL', 'ORAL', 'INHALED']);
  });

  it('is empty for unknown substances or ones without routes', () => {
    expect(substanceRoutes(null)).toEqual([]);
    expect(substanceRoutes(' ')).toEqual([]);
    expect(substanceRoutes('not a real substance')).toEqual([]);
    expect(substanceRoutes('barecanary')).toEqual([]);
  });

  it('reads the real data', () => {
    expect(substanceRoutes('LSD')).toEqual(expect.arrayContaining(['SUBLINGUAL', 'ORAL']));
  });
});

describe('substanceUnits', () => {
  it('uses the chosen route when the data lists it', () => {
    expect(substanceUnits('dosecanary', 'SUBLINGUAL')).toEqual(['MICRO_G']);
    expect(substanceUnits('dosecanary', 'ORAL')).toEqual(['G', 'MG']);
  });

  it('falls back to every route when no route, or an unlisted one, is chosen', () => {
    expect(substanceUnits('dosecanary', null)).toEqual(['MICRO_G', 'G', 'MG', 'ML']);
    expect(substanceUnits('dosecanary', 'RECTAL')).toEqual(['MICRO_G', 'G', 'MG', 'ML']);
  });

  it('is empty when nothing is known', () => {
    expect(substanceUnits('barecanary', null)).toEqual([]);
    expect(substanceUnits(null, 'ORAL')).toEqual([]);
  });

  it('reads the real data', () => {
    expect(substanceUnits('Ketamine', 'INSUFFLATED')).toEqual(['MG']);
  });
});

describe('suggestDoseRoutes', () => {
  it('lists the substance routes first, labelled, then the rest', () => {
    const choices = suggestDoseRoutes('dosecanary', '');
    expect(choices).toHaveLength(DOSE_ROUTES.length);
    expect(choices.slice(0, 3)).toEqual([
      { name: 'Sublingual (Tongue) - listed for dosecanary', value: 'SUBLINGUAL' },
      { name: 'Oral - listed for dosecanary', value: 'ORAL' },
      { name: 'Inhaled - listed for dosecanary', value: 'INHALED' },
    ]);
    expect(choices[3]).toEqual({ name: 'Insufflated (Snorted)', value: 'INSUFFLATED' });
  });

  it('filters by what was typed', () => {
    expect(suggestDoseRoutes('dosecanary', 'in')).toEqual([
      { name: 'Inhaled - listed for dosecanary', value: 'INHALED' },
      { name: 'Insufflated (Snorted)', value: 'INSUFFLATED' },
      { name: 'Intramuscular (IM)', value: 'INTRAMUSCULAR' },
      { name: 'Intravenous (IV)', value: 'INTRAVENOUS' },
    ]);
    expect(suggestDoseRoutes(null, 'snort')).toEqual([{ name: 'Insufflated (Snorted)', value: 'INSUFFLATED' }]);
  });

  it('lists every route in the usual order without a known substance', () => {
    expect(suggestDoseRoutes(null, '')).toEqual(DOSE_ROUTES.map(route => ({ name: route.label, value: route.value })));
  });
});

describe('suggestDoseUnits', () => {
  it('lists the units for the chosen route first', () => {
    const choices = suggestDoseUnits('dosecanary', 'Sublingual', '');
    expect(choices[0]).toEqual({ name: 'µg (micrograms/ug/mcg) - listed for dosecanary', value: 'MICRO_G' });
    expect(choices).toHaveLength(DOSE_UNITS.length);
  });

  it('uses every route when the route is not known yet', () => {
    expect(suggestDoseUnits('dosecanary', null, '').slice(0, 4).map(choice => choice.value))
      .toEqual(['MICRO_G', 'G', 'MG', 'ML']);
  });

  it('filters by what was typed', () => {
    expect(suggestDoseUnits(null, null, 'oz')).toEqual([
      { name: 'oz (ounces)', value: 'OZ' },
      { name: 'fl oz (fluid ounces)', value: 'FLOZ' },
    ]);
    expect(suggestDoseUnits(null, null, 'mcg').map(choice => choice.value)).toEqual(['MICRO_G']);
  });
});
