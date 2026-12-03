/**
 * Hides long numbers in notes (bank accounts, routing numbers, Social Security numbers), keeping the last four digits.
 * Dates like 2026-12-02 are left alone.
 */
export function maskNumbers(text: string): string {
  return text.replace(/\b\d{4}-\d{2}-\d{2}\b|\d{8,}|\d(?:[ -]?\d){8,}/g, (found) =>
    /^\d{4}-\d{2}-\d{2}$/.test(found) ? found : `••••${found.replace(/\D/g, '').slice(-4)}`,
  );
}
