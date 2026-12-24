import { describe, expect, it } from 'vitest';
import { sanitizeNextPath } from '../../../src/lib/safeRedirect.js';

describe('sanitizeNextPath (Gate 4 open-redirect protection)', () => {
  it('blocks open-redirect and control-character vectors', () => {
    const blocked = [
      '//evil',
      '//evil.example/path',
      '/\\evil',
      '/\\evil.example',
      '/\t/evil',
      '/\n/evil',
      '/\r/evil',
      '/\\/x',
      '/%5Cevil',
      '/%5cevil',
      '/%2F%2Fevil',
      '/%2f%2fevil',
      '/%255Cevil',
      '/%09/evil',
      'https://evil',
      'https://evil.example/tai-khoan',
      'http://evil.example',
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      '/dang-nhap',
      '/dang-nhap?next=/admin/users',
      '/dang-ky',
      '/admin/login',
      '/admin/login?next=/admin/users',
      '',
      '   ',
      null,
      undefined,
    ];

    for (const input of blocked) {
      expect(sanitizeNextPath(input), `Expected "${String(input)}" to fall back to /tai-khoan`).toBe(
        '/tai-khoan',
      );
    }
  });

  it('allows valid internal paths with query params and fragments', () => {
    expect(sanitizeNextPath('/admin/users?x=1')).toBe('/admin/users?x=1');
    expect(sanitizeNextPath('/tai-khoan/bao-mat')).toBe('/tai-khoan/bao-mat');
    expect(sanitizeNextPath('/quan-ly/to-chuc?kind=merchant&q=abc')).toBe(
      '/quan-ly/to-chuc?kind=merchant&q=abc',
    );
    expect(sanitizeNextPath('/lang/lang-uoc-le/map#top')).toBe('/lang/lang-uoc-le/map#top');
  });
});
