import { drug_mass_unit, drug_roa } from '@db/tripbot';
import cbData from '../../../assets/data/combinedDB.json';
import { CbSubstance } from '../@types/combined';

type DoseChoice = { name: string; value: string };

export const DOSE_ROUTES: { value: drug_roa; label: string }[] = [
  { value: 'ORAL', label: 'Oral' },
  { value: 'INSUFFLATED', label: 'Insufflated (Snorted)' },
  { value: 'INHALED', label: 'Inhaled' },
  { value: 'SUBLINGUAL', label: 'Sublingual (Tongue)' },
  { value: 'BUCCAL', label: 'Buccal (Gums)' },
  { value: 'RECTAL', label: 'Rectal (Butt)' },
  { value: 'INTRAMUSCULAR', label: 'Intramuscular (IM)' },
  { value: 'INTRAVENOUS', label: 'Intravenous (IV)' },
  { value: 'SUBCUTANIOUS', label: 'Subcutaneous (Under Skin)' },
  { value: 'TOPICAL', label: 'Topical (On Skin)' },
  { value: 'TRANSDERMAL', label: 'Transdermal (Past Skin)' },
];

export const DOSE_UNITS: { value: drug_mass_unit; label: string; short: string }[] = [
  { value: 'MG', label: 'mg (milligrams)', short: 'mg' },
  { value: 'MICRO_G', label: 'µg (micrograms/ug/mcg)', short: 'µg' },
  { value: 'G', label: 'g (grams)', short: 'g' },
  { value: 'ML', label: 'mL (milliliters)', short: 'mL' },
  { value: 'OZ', label: 'oz (ounces)', short: 'oz' },
  { value: 'FLOZ', label: 'fl oz (fluid ounces)', short: 'fl oz' },
];

// Route names used by the combined drug data, mapped to the routes a dose can be recorded with.
// Names not listed here (such as "Fresh" or "HBWR") describe a preparation, not a route, so they are skipped.
const DATA_ROUTES: Record<string, drug_roa> = {
  oral: 'ORAL',
  insufflated: 'INSUFFLATED',
  smoked: 'INHALED',
  vapourized: 'INHALED',
  sublingual: 'SUBLINGUAL',
  buccal: 'BUCCAL',
  rectal: 'RECTAL',
  intramuscular: 'INTRAMUSCULAR',
  intravenous: 'INTRAVENOUS',
  transdermal: 'TRANSDERMAL',
};

const UNIT_ALIASES: Record<string, drug_mass_unit> = {
  mg: 'MG',
  µg: 'MICRO_G',
  μg: 'MICRO_G',
  ug: 'MICRO_G',
  mcg: 'MICRO_G',
  g: 'G',
  ml: 'ML',
  oz: 'OZ',
  floz: 'FLOZ',
};

const drugData = cbData as CbSubstance[];

function findSubstance(substance: string | null): CbSubstance | undefined {
  const wanted = substance?.trim().toLowerCase();
  if (!wanted) return undefined;
  // The updater replaces the shared data in place, so search it on every call.
  return drugData.find(drug => drug.name.toLowerCase() === wanted
    || drug.aliases?.some(alias => alias.toLowerCase() === wanted));
}

function dataRoute(name: string): drug_roa | undefined {
  // Variants such as "Oral(Pure)" or "Insufflated(Pure)" share the base route
  return DATA_ROUTES[name.toLowerCase().replace(/\(.*\)$/, '').trim()];
}

/** Turns a typed or chosen route into a stored route, or null when it is not one. */
export function parseDoseRoute(input: string | null): drug_roa | null {
  const wanted = input?.trim().toLowerCase();
  if (!wanted) return null;
  const route = DOSE_ROUTES.find(r => r.value.toLowerCase() === wanted || r.label.toLowerCase() === wanted);
  return route?.value ?? dataRoute(wanted) ?? null;
}

/** Turns a typed or chosen unit into a stored unit, or null when it is not one. */
export function parseDoseUnit(input: string | null): drug_mass_unit | null {
  const wanted = input?.trim().toLowerCase();
  if (!wanted) return null;
  const unit = DOSE_UNITS.find(u => u.value.toLowerCase() === wanted || u.label.toLowerCase() === wanted);
  return unit?.value ?? UNIT_ALIASES[wanted.replace(/\s+/g, '')] ?? null;
}

export function doseUnitShort(unit: drug_mass_unit): string {
  return DOSE_UNITS.find(u => u.value === unit)?.short ?? unit;
}

/** The routes the drug data lists for a substance, in the data's order. */
export function substanceRoutes(substance: string | null): drug_roa[] {
  const routes = (findSubstance(substance)?.roas ?? [])
    .map(roa => dataRoute(roa.name))
    .filter((route): route is drug_roa => route !== undefined);
  return [...new Set(routes)];
}

/** The units the drug data uses for a substance's doses, limited to one route when it is given. */
export function substanceUnits(substance: string | null, route: drug_roa | null): drug_mass_unit[] {
  const roas = findSubstance(substance)?.roas ?? [];
  const routeRoas = route ? roas.filter(roa => dataRoute(roa.name) === route) : [];
  const units = (routeRoas.length > 0 ? routeRoas : roas)
    .flatMap(roa => roa.dosage ?? [])
    .map(dosage => /\d\s*(µg|μg|ug|mcg|mg|ml|g)\b/i.exec(dosage.value ?? '')?.[1].toLowerCase())
    .filter((unit): unit is string => unit !== undefined)
    .map(unit => UNIT_ALIASES[unit]);
  return [...new Set(units)];
}

function suggest<T extends string>(
  options: { value: T; label: string }[],
  listed: T[],
  substance: string | null,
  typed: string,
): DoseChoice[] {
  const name = findSubstance(substance)?.name;
  // Match from the start of a word, so "in" finds Inhaled but not Sublingual
  const filter = ` ${typed.trim().toLowerCase()}`;
  const ordered = [
    ...listed.map(value => options.find(option => option.value === value) as { value: T; label: string }),
    ...options.filter(option => !listed.includes(option.value)),
  ];
  return ordered
    .filter(option => ` ${option.label.toLowerCase().replace(/[()/]/g, ' ')}`.includes(filter))
    .map(option => ({
      name: listed.includes(option.value) && name ? `${option.label} - listed for ${name}`.slice(0, 100) : option.label,
      value: option.value,
    }));
}

/** Route choices with the substance's own routes first. */
export function suggestDoseRoutes(substance: string | null, typed: string): DoseChoice[] {
  return suggest(DOSE_ROUTES, substanceRoutes(substance), substance, typed);
}

/** Unit choices with the units the substance is dosed in (for the chosen route when known) first. */
export function suggestDoseUnits(substance: string | null, route: string | null, typed: string): DoseChoice[] {
  return suggest(DOSE_UNITS, substanceUnits(substance, parseDoseRoute(route)), substance, typed);
}
