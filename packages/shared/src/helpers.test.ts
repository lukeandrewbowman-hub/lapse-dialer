import { describe, expect, it } from 'vitest';
import { DEFAULT_OUTCOMES, formatPhone, hasRole, normalizePhone, toCents } from './index';

describe('phone', () => {
  it('keys numbers on 10 digits', () => {
    expect(normalizePhone('+1 (555) 201-3344')).toBe('5552013344');
    expect(normalizePhone(5552013344)).toBe('5552013344');
    expect(normalizePhone('201-3344')).toBeNull();
    expect(formatPhone('15552013344')).toBe('(555) 201-3344');
  });
});

describe('money', () => {
  it('reads carrier amounts as cents', () => {
    expect(toCents('$1,234.50')).toBe(123450);
    expect(toCents('(12.00)')).toBe(-1200);
    expect(toCents(19.99)).toBe(1999);
    expect(toCents('n/a')).toBeNull();
  });
});

describe('rules', () => {
  it('ranks roles', () => {
    expect(hasRole('admin', 'manager')).toBe(true);
    expect(hasRole('agent', 'manager')).toBe(false);
  });
  it('only redials voicemail and no answer', () => {
    expect(DEFAULT_OUTCOMES.filter((o) => !o.isFinal).map((o) => o.name)).toEqual(['Left voicemail', 'No answer']);
  });
});
