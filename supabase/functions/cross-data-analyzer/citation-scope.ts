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
export function onlyMentionsReactivation(title: string): boolean {
  const words = diseaseWords(title);
  return /\b(?:zoster|zona|shingles|ramsay hunt|reactivation of (?:the )?vzv|vzv reactivation)\b/.test(words) &&
    !chickenpox.test(words);
}
