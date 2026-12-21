export type SerotoninSyndromeInfo = {
  title: string;
  mild: string[];
  severe: string[];
  treatment: string;
};

/**
 * Serotonin syndrome symptoms and treatment, as written by the TripSit team (issue #467).
 * Keep the wording unchanged unless the team revises it.
 * @return {SerotoninSyndromeInfo} The symptom lists and treatment text
 */
export function serotoninSyndrome(): SerotoninSyndromeInfo {
  return {
    title: 'Symptoms of Serotonin Syndrome',
    mild: [
      'Agitation/restlessness',
      'Insomnia',
      'Confusion',
      'Increased heart rate and blood pressure',
      'Dilated pupils',
      'Muscle twitches',
      'Muscle rigidity',
      'Heavy sweating',
      'Diarrhea',
      'Shivering/goosebumps',
      'Headache',
    ],
    severe: [
      'Fever above 41.1C or 106F',
      'Tremors',
      'Seizures',
      'Irregular heartbeat',
      'Loss of consciousness',
    ],
    treatment: 'Treatment for SS is largely symptom management. If symptoms are relatively mild they can often be '
      + 'managed at home. However, in cases of severe SS, medical attention is required. When in doubt, refer someone '
      + 'to emergency services or have them contact a nurse line or poison control for concrete medical advice.',
  };
}

export default serotoninSyndrome;
