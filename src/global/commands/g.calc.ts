import { convertOpioid, OpioidCalcResult } from '../utils/opioids';
import drugDataTripsit from '../../../assets/data/tripsitDB.json';

const F = f(__filename);

export type DxmDataType = {
  First: { min: number, max: number };
  Second: { min: number, max: number };
  Third: { min: number, max: number };
  Fourth: { min: number, max: number };
};

type ReturnType = {
  data: DxmDataType;
  units: string;
};

type KetaDosage = {
  insufflated: string,
  rectal: string,
};

type Dosage = {
  threshold: string;
  light: string;
  common: string;
  strong: string;
  kHole: string;
};

const dxmData:DxmDataType = {
  First: { min: 1.5, max: 2.5 },
  Second: { min: 2.5, max: 7.5 },
  Third: { min: 7.5, max: 15 },
  Fourth: { min: 15, max: 20 },
};

// mg of dextromethorphan per unit, and how that unit is shown, for each product the command offers
const DXM_PRODUCTS: Record<string, { roaValue: number; units: string }> = {
  'RoboCough (ml)': { roaValue: 10, units: '(ml)' },
  'Robitussin DX (oz)': { roaValue: 88.5, units: '(oz)' },
  'Robitussin DX (ml)': { roaValue: 3, units: '(ml)' },
  'Robitussin Gelcaps (15 mg caps)': { roaValue: 15, units: '(15 mg caps)' },
  'Pure (mg)': { roaValue: 1, units: '(mg)' },
  '30mg Gelcaps (30 mg caps)': { roaValue: 30, units: '(30 mg caps)' },
  'RoboTablets (30 mg tablets)': { roaValue: 40.9322, units: '(30 mg tablets)' },
};

/**
 * Calculate benzo dosages
 * @param {number} dosage
 * @param {string} drugA
 * @param {string} drugB
 * @return {Promise<string | number>}
 */
export async function calcBenzo(
  dosage:number,
  drugA:string,
  drugB:string,
):Promise<number> {
  const drugDataA = drugDataTripsit[drugA as keyof typeof drugDataTripsit];

  if (!drugDataA) {
    const response = `${drugA} was not found in db, did you spell that right?`;
    log.error(F, `${response}`);
    return -1;
  }

  if (!Object.hasOwn(drugDataA.properties, 'dose_to_diazepam')) {
    const response = `${drugA} does not have a conversion property, you should not have been able to select this!`;
    log.error(F, `${response}`);
    return -1;
  }

  const regex = /\d+(?:\.\d+)?/;
  const convertedDoseA = regex.exec(drugDataA.properties['dose_to_diazepam' as keyof typeof drugDataA.properties]) as RegExpExecArray; // eslint-disable-line @stylistic/max-len

  const drugDataB = drugDataTripsit[drugB as keyof typeof drugDataTripsit];

  if (!drugDataB) {
    const response = `${drugB} was not found in db, did you spell that right?`;
    log.error(F, `${response}`);
    return -1;
  }

  if (!Object.hasOwn(drugDataB.properties, 'dose_to_diazepam')) {
    const response = `${drugB} does not have a conversion property, you should not have been able to select this!`;
    log.error(F, `${response}`);
    return -1;
  }

  const convertedDoseB = regex.exec(drugDataB.properties['dose_to_diazepam' as keyof typeof drugDataB.properties]) as RegExpExecArray; // eslint-disable-line @stylistic/max-len

  const result = (dosage / parseFloat(convertedDoseA.toString())) * parseFloat(convertedDoseB.toString());
  const rounded = Math.round(result * 100) / 100;
  log.info(F, `response: ${JSON.stringify(rounded, null, 2)}`);
  return rounded;
}

/**
 * @param {number} givenWeight
 * @param {string} weightUnits
 * @param {string} taking
 * @return {any}
 */
export async function calcDxm(givenWeight:number, weightUnits:string, taking:string):Promise<ReturnType> {
  // An unknown product would divide by zero and show Infinity or NaN as a dose, so refuse it instead
  if (!Object.hasOwn(DXM_PRODUCTS, taking)) throw new Error(`Unknown DXM product: ${taking}`);
  const { roaValue, units } = DXM_PRODUCTS[taking];
  const calcWeight = (weightUnits === 'lbs' ? givenWeight * 0.453592 : givenWeight) / roaValue;

  // A fresh result per call, so simultaneous calculations never share one object
  const data = {} as DxmDataType;
  Object.keys(dxmData).forEach(key => {
    const min = Math.round((dxmData[key as keyof DxmDataType].min * calcWeight) * 100) / 100;
    const max = Math.round((dxmData[key as keyof DxmDataType].max * calcWeight) * 100) / 100;
    data[key as keyof DxmDataType] = {
      min,
      max,
    };
  });

  return { data, units };
}

/**
 * Calculates insuffilated dosages
 * @param {number} weightInLbs Weight in lbs
 * @return {any} Something
 */
export async function generateInsufflatedDosages(weightInLbs:number):Promise<Dosage> {
  return {
    threshold: `${Math.round(weightInLbs * 0.1)}mg`,
    light: `${Math.round(weightInLbs * 0.15)}mg`,
    common: `${Math.round(weightInLbs * 0.3)}mg`,
    strong: `${Math.round(weightInLbs * 0.5)}mg-${Math.round(weightInLbs * 0.75)}mg`,
    kHole: `${Math.round(weightInLbs)}mg`,
  };
}

/**
 * Calculates rectal dosages
 * @param {number} weightInLbs Weight in lbs
 * @return {any} Something
 */
export async function generateRectalDosages(weightInLbs:number):Promise<Dosage> {
  return {
    threshold: `${Math.round(weightInLbs * 0.3)}mg`,
    light: `${Math.round(weightInLbs * 0.5)}mg`,
    common: `${Math.round(weightInLbs * 0.75)}mg-${Math.round(weightInLbs * 2)}mg`,
    strong: `${Math.round(weightInLbs * 2)}mg-${Math.round(weightInLbs * 2.5)}mg`,
    kHole: `${Math.round(weightInLbs * 3)}mg-${Math.round(weightInLbs * 4)}mg`,
  };
}

/**
 * Calculates ketamine dosages
 * @param {number} weight Weight in lbs
 * @param {'lbs' | 'kg'} unit
 * @return {ketaDosage}
 */
export async function calcKetamine(weight:number, unit:'lbs' | 'kg'):Promise<KetaDosage> {
  const calcWeight = unit === 'kg' ? weight * 2.20462 : weight;

  const noseDose = await generateInsufflatedDosages(calcWeight);
  let noseDoseString = '' as string;
  Object.keys(noseDose).forEach(key => {
    const title = key.charAt(0).toUpperCase() + key.slice(1);
    noseDoseString += `**${title}**: ${noseDose[key as keyof typeof noseDose]}\n`;
  });

  const buttDose = await generateRectalDosages(calcWeight);
  let buttDoseString = '' as string;
  Object.keys(buttDose).forEach(key => {
    const title = key.charAt(0).toUpperCase() + key.slice(1);
    buttDoseString += `**${title}**: ${buttDose[key as keyof typeof buttDose]}\n`;
  });

  const kData = {
    insufflated: noseDoseString,
    rectal: buttDoseString,
  };

  log.info(F, `response: ${JSON.stringify(kData, null, 2)}`);
  return kData;
}

export async function calcMDMA(weight: number, unit: 'lbs' | 'kg'): Promise<{
  '🌱 First Time': string;
  '🔆 Light': string;
  '🌟 Common': string;
  '💪 Strong': string;
  '⚠️ Max': string;
}> {
  const weightInKgs = unit === 'lbs' ? weight * 0.453592 : weight;
  return {
    '🌱 First Time': `${Math.round(weightInKgs * 0.8)}mg (0.8mg/kg)`,
    '🔆 Light': `${Math.round(weightInKgs * 1.2)}mg (1.2mg/kg)`,
    '🌟 Common': `${Math.round(weightInKgs * 1.5)}mg (1.5mg/kg)`,
    '💪 Strong': `${Math.round(weightInKgs * 1.7)}mg (1.7mg/kg)`,
    '⚠️ Max': `${Math.round(weightInKgs * 2.0)}mg (2.0mg/kg)`,
  };
}

/**
 * Calculate how much of a solvent to use for a given amount of a substance to get the wanted
 * dose per push
 * @return {string}
 */
export async function calcSolvent(substance:number, mgpp:number, mlpp:number):Promise<number> {
  return Number(((substance / mgpp) * mlpp).toFixed(2));
}

/**
 *Calculate how much of a substance you need for a given amount of solvent to archieve the wanted dose per push
 */
export async function calcSubstance(solvent:number, mgpp:number, mlpp:number):Promise<number> {
  return Number(((solvent * mgpp) / mlpp).toFixed(2));
}

/**
 * Does something
 * @param {number} lastDose
 * @param {number} days
 * @param {number | null} desiredDose
 */
export async function calcPsychedelics(
  lastDose:number,
  days:number,
  desiredDose:number | null,
):Promise<number> {
  let estimatedDosage = (lastDose / 100) * 280.059565 * (days ** -0.412565956);
  let newAmount = 0;
  if (desiredDose) {
    estimatedDosage += (desiredDose - lastDose);
    newAmount = ((estimatedDosage < desiredDose) ? desiredDose : estimatedDosage);
  } else {
    newAmount = ((estimatedDosage < lastDose) ? lastDose : estimatedDosage);
  }

  const result = Math.round(newAmount * 10) / 10;

  log.info(F, `response: ${JSON.stringify(result, null, 2)}`);

  return result;
}

/**
 * Convert a dose of one opioid into the equivalent dose of another.
 * Every conversion runs through oral morphine, which is the reference point the source table is built on.
 * @param {number} dose Dose in milligrams
 * @param {string} from Name or alias of the opioid being converted from
 * @param {string} to Name or alias of the opioid being converted to
 * @return {Promise<OpioidCalcResult>} A described failure rather than null when the inputs do not resolve
 */
export async function calcOpioid(
  dose:number,
  from:string,
  to:string,
):Promise<OpioidCalcResult> {
  // convertOpioid logs each failure with its reason, so there is nothing useful to add here.
  return convertOpioid(dose, from, to);
}
