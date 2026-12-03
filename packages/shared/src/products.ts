/** Heart attack, Cancer or Dental, when a product's name or code gives it away. */
export function kindOf(text: unknown): string | null {
  const t = String(text ?? '');
  if (/heart|stroke|cardi/i.test(t)) return 'Heart attack';
  if (/chas|cancer|onco/i.test(t)) return 'Cancer';
  if (/dental|vision|hearing|\bdvh\b/i.test(t)) return 'Dental';
  return null;
}

/** What agents see for a product: the team's own name for its code, then its kind, then the code itself. */
export const productLabel = (code: string | null | undefined, names: Record<string, string>, kind?: string | null): string =>
  names[(code ?? '').toUpperCase()] ?? kind ?? kindOf(code) ?? (code || 'Policy');
