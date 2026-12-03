/** The 10-digit US number used to key clients, or null if the value isn't one. */
export function normalizePhone(value: unknown): string | null {
  let digits = String(value ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) digits = digits.slice(1);
  return digits.length === 10 ? digits : null;
}

export function formatPhone(value: string): string {
  const d = normalizePhone(value);
  return d ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : value;
}
