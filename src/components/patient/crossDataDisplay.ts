import { RELATION_ENGINE_VERSION, type RelationMetadata } from '../../../supabase/functions/cross-data-analyzer/relation-contract';
import { frenchMedicalLabel } from '../../../supabase/functions/_shared/medical-terminology';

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

type DisplayRelation = RelationMetadata & {
  from: string; to: string; fromType?: string; toType?: string;
  dangerLevel?: string; webSources?: string[]; evidence?: string;
};

/** Only attach a conditional indication to a disease when the reviewed edge
 * identifies that use and its precise product/population scope is understood. */
export function clinicalRoleLabel(link: DisplayRelation): string | undefined {
  if (link.validationVersion !== RELATION_ENGINE_VERSION || link.fromType !== 'medication' ||
      link.toType !== 'pathology' || link.relationKind !== 'indication' ||
      !clinicalSourceUrls(link.webSources).length) return;
  const disease = frenchMedicalLabel(link.to);
  if (/^prednisolone$/i.test(link.from) && /^syndrome néphrotique(?:$|,)/i.test(disease))
    return 'Traite certaines formes pédiatriques · indication individuelle à confirmer';
  if (/^aciclovir\b.*(?:perfusion|intraveineu|\bIV\b)/i.test(link.from) && disease === 'Varicelle')
    return 'Antiviral IV si forme grave ou immunodépression';
  if (link.conditionalIndication) return 'Indication conditionnelle · ' + link.conditionalIndication;
}

export function principalRelation(link: DisplayRelation): boolean {
  return Boolean(clinicalDangerLabel(link) || clinicalRoleLabel(link)) ||
    (link.evidenceSupport === 'direct' && ['indication', 'manifestation', 'contraindication'].includes(link.relationKind ?? ''));
}

/** Keep separate mechanisms and their citations inside one alert per typed pair. */
export function groupRiskPairs<T extends DisplayRelation>(links: T[]): T[][] {
  const grouped = new Map<string, T[]>();
  for (const link of links) {
    const pair = JSON.stringify([[link.fromType, link.from], [link.toType, link.to]].sort());
    const group = grouped.get(pair) ?? [];
    group.push(link);
    grouped.set(pair, group);
  }
  const priority = (link: T) => clinicalDangerLabel(link) ? (link.dangerLevel === 'critical' ? 2 : 1) : 0;
  return [...grouped.values()].map(group => group.sort((a, b) => priority(b) - priority(a)));
}

/** Older snapshots predate structured final corrections. Repair only the
 * documented susceptibility finding, keeping separate reports of relapse intact. */
export function reconcileArchivedDirection<T extends DisplayRelation>(link: T): T {
  if (link.relationKind !== 'risk_factor' || link.fromType !== 'pathology' || link.toType !== 'pathology' ||
      !needsVaricellaWarning([link.from, link.to]) || frenchMedicalLabel(link.from) !== 'Varicelle' ||
      !clinicalSourceUrls(link.webSources).length || !link.evidence?.includes('risque infectieux accru dans les maladies glomérulaires')) return link;
  return { ...link, from: link.to, to: link.from, evidenceSupport: 'contextual' };
}

export function graphEntityLabel(name: string): string {
  const label = frenchMedicalLabel(name);
  return label.replace(/^(Syndrome néphrotique), IIa 26$/i, '$1');
}

export function riskContextLabel(link: DisplayRelation): string | undefined {
  if (!clinicalDangerLabel(link) || frenchMedicalLabel(link.to) !== 'Varicelle') return;
  if (link.fromType === 'medication' && /^prednisolone$/i.test(link.from))
    return 'Risque de forme grave · exposition systémique et immunité à vérifier';
  if (link.fromType === 'pathology' && needsVaricellaWarning([link.from, link.to]))
    return 'Risque infectieux · immunosuppression à vérifier';
}
