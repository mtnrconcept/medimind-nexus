import { medicalSearchTerms, normalizeSearchText } from '../_shared/medical-terminology.ts';
import type { PairCandidate } from './analysis-utils.ts';

export function includesChickenpox(pair: PairCandidate): boolean {
  return [pair.left, pair.right].some(entity => entity.type === 'pathology' &&
    medicalSearchTerms(entity).some(mentionsChickenpox));
}

function diseaseWords(text: string): string {
  // VZV names the virus and cannot identify the clinical manifestation.
  return normalizeSearchText(text)
    .replace(/\bvaricell[ae] zoster virus\b|\bvirus (?:de la )?varicelle (?:et du )?zona\b/g, 'vzv')
    .replace(/\bvaricella zoster\b/g, 'zoster');
}

const chickenpox = /\b(?:varicella|varicelle|chicken ?pox|primary vzv)\b/;

export function mentionsChickenpox(text: string): boolean {
  return chickenpox.test(diseaseWords(text));
}

/** A scope conflict can rule a citation out. Passing this test cannot establish relevance. */
export function outsideHumanChickenpoxScope(title: string): boolean {
  // Vaccination history in a zoster title does not identify primary chickenpox as the illness studied.
  const words = diseaseWords(title).replace(/\b(?:varicella|varicelle|chicken ?pox) vaccin(?:e|es|ation|ations)\b/g, 'vaccine');
  // A simian varicella virus study cannot itself establish a human chickenpox relation.
  if (/\bsimian varicella virus\b/.test(words)) return true;
  return /\b(?:zoster|zona|shingles|ramsay hunt|reactivation of (?:the )?vzv|vzv reactivation)\b/.test(words) &&
    !chickenpox.test(words);
}

export function includesPrednisone(pair: PairCandidate): boolean {
  return [pair.left, pair.right].some(entity => entity.type === 'medication' &&
    medicalSearchTerms(entity).some(term => term.toLowerCase() === 'prednisone'));
}

/** A reference unit in a quoted dose does not identify the corticosteroid administered. */
export function onlyPrednisoneEquivalent(passage: string): boolean {
  const words = normalizeSearchText(passage);
  if (!/\bprednisone\b/.test(words)) return false;
  const otherMentions = words.replace(/\bprednisone equivalents?\b|\bequivalente?s? (?:of |to |de |a |en |doses? |dosage |per |par |day |jour |[0-9]+ |mg |kg |m2 ){0,16}prednisone\b/g, '');
  return !/\bprednisone\b/.test(otherMentions);
}
