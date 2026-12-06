import { describe, it, expect } from 'vitest';
import { normalizeTarget, isValidTarget, displayTarget } from '../url';

describe('normalizeTarget', () => {
  it('adds https to bare domains', () => {
    expect(normalizeTarget('example.com')).toBe('https://example.com/');
    expect(normalizeTarget('google.com')).toBe('https://google.com/');
  });

  it('preserves existing protocol', () => {
    expect(normalizeTarget('https://example.com/path')).toBe('https://example.com/path');
    expect(normalizeTarget('http://localhost:8080')).toBe('http://localhost:8080/');
  });

  it('rejects empty', () => {
    expect(() => normalizeTarget('')).toThrow();
    expect(() => normalizeTarget('   ')).toThrow();
  });

  it('validates', () => {
    expect(isValidTarget('cloudflare.com')).toBe(true);
    expect(isValidTarget('not a host!!!')).toBe(false);
  });

  it('displayTarget strips default path', () => {
    expect(displayTarget('https://example.com/')).toBe('example.com');
  });
});
