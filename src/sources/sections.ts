import type { Section } from '../domain/types';

/** 依章節標題推斷章節類型 */
export function sectionFromTitle(title: string, secType = ''): Section {
  const t = (secType + ' ' + title).toLowerCase();
  if (/limitation|shortcoming/.test(t)) return 'limitations';
  if (/future (work|research|direction|perspective)|outlook/.test(t)) return 'limitations';
  if (/supplement|additional file|appendix/.test(t)) return 'supplementary';
  if (/method|material|experimental (design|setup|procedure)|procedure|protocol|study design|data collection|statistical analys/.test(t)) return 'methods';
  if (/result/.test(t)) return 'results';
  if (/discussion|conclusion|summary|implication/.test(t)) return 'discussion';
  if (/intro|background|overview|motivation|objective|purpose|aim/.test(t)) return 'introduction';
  if (/abstract/.test(t)) return 'abstract';
  return 'other';
}

