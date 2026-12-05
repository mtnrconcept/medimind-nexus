import { CLINICAL_PREDICATES, compatiblePredicate, predicateWords } from '../../../supabase/functions/cross-data-analyzer/clinical-predicates';
import { RELATION_ENGINE_VERSION, type RelationMetadata } from '../../../supabase/functions/cross-data-analyzer/relation-contract';
import { frenchMedicalLabel } from '../../../supabase/functions/_shared/medical-terminology';

export const clinicalLegendEntries = [
  ...CLINICAL_PREDICATES.map(key => {
    const direct = predicateWords(key, true);
    const possible = predicateWords(key, false);
    return [...new Set([direct.active, possible.active, direct.passive, possible.passive].filter(Boolean))].join(' · ');
  }),
  'Augmente, diminue ou annule l’effet de · Augmente la toxicité de',
  'A été administré avec · A été observé avec',
  'Interaction dangereuse · Contre-indication rapportée · Danger élevé selon le contexte',
];

export interface CrossDataDisplayLink {
  fromType?: string;
  toType?: string;
  isAppropriate?: boolean;
  relationKind?: string;
  validationVersion?: number;
  evidenceSupport?: string;
}

export function isTherapeuticAppropriatenessLink(link: CrossDataDisplayLink): boolean {
  return (
    (link.fromType === 'medication' || link.fromType === 'treatment') &&
    link.toType === 'pathology'
  );
}

export function supportsAppropriatenessBadge(link: CrossDataDisplayLink): boolean {
  // A model's appropriateness boolean is never a prescribing decision.
  return false;
}

export function isAppropriatenessWarning(link: CrossDataDisplayLink): boolean {
  return supportsAppropriatenessBadge(link) && link.isAppropriate === false;
}

export function isAppropriatenessSuccess(link: CrossDataDisplayLink): boolean {
  return supportsAppropriatenessBadge(link) && link.isAppropriate === true;
}

export function getAppropriatenessBadgeLabel(link: CrossDataDisplayLink): string | null {
  if (!supportsAppropriatenessBadge(link)) return null;
  return link.isAppropriate ? 'Adapté' : 'Contre-indiqué';
}

export interface PairResearchDisplay { status?: 'matched' | 'empty' | 'unavailable'; sources?: unknown[] }
export function matrixEvidenceLabel(research: PairResearchDisplay | undefined, examined: boolean): string {
  if (research?.status === 'unavailable') return 'Source indisponible';
  if (!examined) return 'En attente';
  if (!research?.sources?.length) return 'Preuves insuffisantes';
  return 'Lien non conclu';
}
export function canDisplayRiskScore(links: unknown[] | undefined, score: number | null | undefined): boolean {
  // No clinically calibrated score exists in this tool.
  return false;
}

const interactionEffects: Readonly<Record<string, string>> = {
  increase_effect: 'Potentialisation / augmentation de l’effet',
  decrease_effect: 'Diminution de l’effet',
  cancel_effect: 'Annulation d’effet rapportée',
  increase_toxicity: 'Augmentation de la toxicité',
  mixed: 'Effets multiples',
  unknown: 'Effet non déterminé',
};

/** Preserve the reported effect; a decrease never implies complete cancellation. */
export function interactionEffectLabel(effect: string | undefined): string | null {
  return effect && Object.prototype.hasOwnProperty.call(interactionEffects, effect) ? interactionEffects[effect] : null;
}

/** Bibliographic links may navigate only to HTTPS pages, never active URLs or embedded credentials. */
export function clinicalSourceUrls(values: readonly string[] | undefined): string[] {
  return [...new Set((Array.isArray(values) ? values : []).flatMap(value => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password ? [url.href] : [];
    } catch { return []; }
  }))];
}

const harmfulKinds = new Set(['risk_factor', 'adverse_effect', 'disease_worsening', 'contraindication', 'interaction', 'symptom_cascade']);

export function clinicalDangerLabel(link: RelationMetadata & { dangerLevel?: string; webSources?: readonly string[] }): string | null {
  if (link.validationVersion !== RELATION_ENGINE_VERSION || !harmfulKinds.has(link.relationKind ?? '') ||
      !['high', 'critical'].includes(link.dangerLevel ?? '') || !link.evidenceSupport) return null;
  const traced = link.citationVerification === 'provider_trace' && clinicalSourceUrls(link.webSources).length > 0;
  const quoted = link.evidenceQuotes?.some(quote => quote.quote?.trim() && clinicalSourceUrls([quote.url]).length > 0);
  if (!traced && !quoted) return null;
  const label = link.dangerLevel === 'critical' ? 'Danger critique' : 'Danger élevé';
  return link.evidenceSupport === 'contextual' || link.contextLimitations?.length ? label + ' · contexte à vérifier' : label;
}

/** Catalogue names for active disease. A vaccination or a prior infection is a different concept. */
export function needsVaricellaWarning(diagnoses: string[]): boolean {
  const labels = diagnoses.map(name => frenchMedicalLabel(name).trim().toLowerCase());
  const nephrotic = /^(?:syndrome néphrotique(?: cortico(?:dépendant|sensible|résistant)| à rechutes fréquentes)?|(?:(?:steroid[- ](?:dependent|sensitive|resistant)|frequently relapsing) )?nephrotic syndrome)(?:$|,)/;
  const chickenpox = /^(?:varicelle(?: sans complication| avec complications?)?|varicella (?:encephalitis|meningitis|pneumonia|with (?:other )?(?:neurological )?complications?))$/;
  return labels.some(name => nephrotic.test(name)) && labels.some(name => chickenpox.test(name));
}

/** The passive wording describes the same sourced fact read from the other axis. */
export function matrixRelationWords(link: RelationMetadata & { from?: string; to?: string; fromType?: string; toType?: string; dangerLevel?: string; webSources?: readonly string[] }) {
  const kind = link.relationKind;
  const sourced = (link.citationVerification === 'provider_trace' && clinicalSourceUrls(link.webSources).length > 0)
    || link.evidenceQuotes?.some(q => q.quote?.trim() && clinicalSourceUrls([q.url]).length > 0);
  if (link.validationVersion !== RELATION_ENGINE_VERSION || !kind || !sourced || !link.evidenceSupport)
    return { active: 'Lien à vérifier', passive: null };
  const direct = link.evidenceSupport === 'direct';
  if (kind === 'risk_factor' && clinicalDangerLabel(link) && frenchMedicalLabel(link.to ?? '') === 'Varicelle' &&
      needsVaricellaWarning([link.from ?? '', link.to ?? '']) &&
      clinicalSourceUrls(link.webSources).some(url => /^https:\/\/(?:www\.cdc\.gov\/chickenpox\/hcp\/clinical-guidance\/|pmc\.ncbi\.nlm\.nih\.gov\/articles\/PMC(?:7316686|9589698)\/)/.test(url))) {
    return { active: 'Peut rendre la varicelle plus grave sous immunosuppression', passive: null };
  }
  if (kind === 'indication' && direct && /^(?:aciclovir|acyclovir)\b/i.test(link.from ?? '') &&
      /\b(?:perfusion|intravenous|intraveineu\w*|iv)\b/i.test(link.from ?? '') &&
      frenchMedicalLabel(link.to ?? '') === 'Varicelle' &&
      clinicalSourceUrls(link.webSources).some(url => /^https:\/\/www\.cdc\.gov\/chickenpox\/hcp\/clinical-guidance\/(?:index\.html)?(?:#.*)?$/.test(url))) {
    return { active: 'Traite la varicelle si elle est grave ou en cas d’immunodépression', passive: 'Peut être traitée par voie IV si forme grave ou immunodépression' };
  }
  const established = direct && link.predicateBasis === 'guideline' && !link.contextLimitations?.length &&
      clinicalSourceUrls(link.webSources).some(url => /(^|\.)(kdigo\.org|cdc\.gov|fda\.gov|ema\.europa\.eu|nice\.org\.uk|has-sante\.fr|swissmedic\.ch|swissmedicinfo\.ch|ansm\.sante\.fr|medicaments\.gouv\.fr|who\.int)$/.test(new URL(url).hostname));
  if (compatiblePredicate(link.clinicalPredicate, kind, link.fromType, link.toType)) {
    return predicateWords(link.clinicalPredicate, established);
  }
  switch (kind) {
    case 'indication': return direct
      ? { active: 'Est utilisé pour traiter', passive: 'Peut être traité par' }
      : { active: 'Est étudié pour traiter', passive: 'Fait l’objet d’études avec' };
    case 'adjunctive_use': return { active: 'Est utilisé en complément pour', passive: 'A été pris en charge en complément avec' };
    case 'symptom_relief': return { active: direct ? 'Peut soulager' : 'Est étudié pour soulager', passive: direct ? 'Peut être soulagé par' : null };
    case 'manifestation': return direct
      ? { active: 'Peut se manifester par', passive: 'Peut être un symptôme de' }
      : { active: 'A été observé avec', passive: null };
    case 'adverse_effect': return direct
      ? { active: 'Peut causer', passive: 'Peut être un effet indésirable de' }
      : { active: 'A été associé à', passive: 'A été observé avec' };
    case 'disease_worsening': return { active: direct ? 'Peut aggraver' : 'Aggravation possible à vérifier', passive: direct ? 'Peut être aggravé par' : null };
    case 'risk_factor': return { active: direct ? 'Augmente le risque lié à' : 'Peut augmenter le risque lié à', passive: null };
    case 'contraindication': return { active: established ? 'Est contre-indiqué en cas de' : direct ? 'Contre-indication rapportée en cas de' : 'Nécessite des précautions en cas de', passive: null };
    case 'symptom_cascade': return { active: 'Peut être suivi de', passive: 'Peut survenir après' };
    case 'association': return { active: 'A été observé avec', passive: null };
    case 'coadministration': return { active: 'A été administré avec', passive: null };
    case 'interaction': {
      const effect = link.interactionEffect;
      const effects = {
        increase_effect: 'Peut augmenter l’effet de', decrease_effect: 'Peut diminuer l’effet de',
        cancel_effect: 'Peut annuler l’effet de', increase_toxicity: 'Peut augmenter la toxicité de',
        mixed: 'Peut modifier plusieurs effets de', unknown: 'Peut interagir avec',
      };
      const affirmed = {increase_effect:'Augmente l’effet de', decrease_effect:'Diminue l’effet de',
        cancel_effect:'Annule l’effet de', increase_toxicity:'Augmente la toxicité de', mixed:effects.mixed, unknown:effects.unknown};
      const labels = established ? affirmed : effects;
      return { active: effect && Object.prototype.hasOwnProperty.call(labels, effect) ? labels[effect] : labels.unknown, passive: null };
    }
    default: return { active: 'Lien non établi', passive: null };
  }
}
