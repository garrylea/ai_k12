import { describe, expect, it } from 'vitest';
import { normalizeModelBaseUrl } from './base-url.util.js';

describe('normalizeModelBaseUrl', () => {
  it('裸根原样返回', () => {
    expect(normalizeModelBaseUrl('http://host:12345')).toBe('http://host:12345');
  });

  it('去掉末尾斜杠', () => {
    expect(normalizeModelBaseUrl('http://host:12345/')).toBe('http://host:12345');
    expect(normalizeModelBaseUrl('http://host:12345///')).toBe('http://host:12345');
  });

  it('去掉末尾 /v1', () => {
    expect(normalizeModelBaseUrl('http://host:12345/v1')).toBe('http://host:12345');
  });

  it('去掉末尾 /v1/', () => {
    expect(normalizeModelBaseUrl('http://host:12345/v1/')).toBe('http://host:12345');
  });
});
