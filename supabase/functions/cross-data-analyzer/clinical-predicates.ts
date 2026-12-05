/** Supplemental predicates describe the source-to-target direction of one cited link. */
const vocabulary = {
  treats: ["indication","Traite","Peut être utilisé pour traiter","Est traité par","Peut être traité par"],
  helps_treat: ["adjunctive_use","Aide à traiter","Peut aider à traiter","Est traité en complément par","Peut être traité en complément par"],
  studied: ["indication","Est étudié pour traiter","Est étudié pour traiter",null,null],
  relieves: ["symptom_relief","Soulage","Peut soulager","Est soulagé par","Peut être soulagé par"],
  frequency: ["symptom_relief","Réduit la fréquence de","Peut réduire la fréquence de",null,null],
  intensity: ["symptom_relief","Réduit l’intensité de","Peut réduire l’intensité de",null,null],
  prevents: ["indication","Prévient","Peut prévenir",null,null],
  risk_reduction: ["indication","Réduit le risque de","Peut réduire le risque de",null,null],
  relapse_prevention: ["indication","Réduit le risque de rechute de","Peut réduire le risque de rechute de",null,null],
  severe_prevention: ["indication","Protège contre les formes graves de","Peut protéger contre les formes graves de",null,null],
  symptom_of: ["manifestation","Se manifeste par","Peut se manifester par","Est un symptôme de","Peut être un symptôme de"],
  sign_of: ["manifestation","A pour signe","Peut se manifester par","Est un signe de","Peut être un signe de"],
  causes: ["association adverse_effect symptom_cascade","Cause","Peut causer","Est causé par","Peut être causé par"],
  relapse_trigger: ["risk_factor","Déclenche une rechute de","Peut déclencher une rechute de",null,null],
  worsens: ["disease_worsening","Aggrave","Peut aggraver","Est aggravé par","Peut être aggravé par"],
  severe_form: ["risk_factor","Augmente le risque de forme grave de","Peut augmenter le risque de forme grave de",null,null],
  complication: ["association","Peut se compliquer de","Peut se compliquer de","Est une complication de","Peut être une complication de"],
  side_effect: ["adverse_effect","Peut provoquer comme effet indésirable","Peut provoquer comme effet indésirable","Est un effet indésirable rapporté de","Peut être un effet indésirable de"],
  side_effect_risk: ["interaction","Augmente le risque d’effet indésirable de","Peut augmenter le risque d’effet indésirable de",null,null],
  raises_concentration: ["interaction","Augmente la concentration de","Peut augmenter la concentration de",null,null],
  lowers_concentration: ["interaction","Diminue la concentration de","Peut diminuer la concentration de",null,null],
  additive: ["interaction","Cumule ses effets avec","Peut cumuler ses effets avec",null,null],
  avoid: ["interaction contraindication","Association à éviter avec","Association à réévaluer avec",null,null],
  monitor: ["interaction risk_factor contraindication","Nécessite une surveillance avec","Peut nécessiter une surveillance avec",null,null],
  precaution: ["contraindication risk_factor","Nécessite une précaution en cas de","Peut nécessiter une précaution en cas de",null,null],
  observed_after: ["association","A été observé après","A été observé après",null,null],
  single_case: ["association","A été rapporté dans un cas isolé avec","A été rapporté dans un cas isolé avec",null,null],
  suggests: ["association","Évoque","Peut évoquer",null,null],
  mimics: ["association","Peut imiter","Peut imiter",null,null],
  masks: ["association","Peut masquer","Peut masquer",null,null],
  confusable: ["association","Peut être confondu avec","Peut être confondu avec",null,null],
} as const;
export type ClinicalPredicate = keyof typeof vocabulary;
export const CLINICAL_PREDICATES = Object.keys(vocabulary) as ClinicalPredicate[];

export function compatiblePredicate(value: unknown, kind: string, from?: string, to?: string): value is ClinicalPredicate {
  if (typeof value !== 'string' || !Object.prototype.hasOwnProperty.call(vocabulary, value)) return false;
  if (!vocabulary[value as ClinicalPredicate][0].split(' ').includes(kind)) return false;
  if (['complication', 'confusable', 'mimics'].includes(value)) return from === 'pathology' && to === 'pathology';
  if (value === 'suggests') return from === 'symptom' && to === 'pathology';
  if (value === 'causes') return to === 'pathology' || to === 'symptom';
  if (value === 'masks') return to === 'symptom' || to === 'pathology';
  return true;
}
export function predicateWords(key: ClinicalPredicate, established: boolean) {
  const words = vocabulary[key];
  return { active: words[established ? 1 : 2], passive: words[established ? 3 : 4] };
}
