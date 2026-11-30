import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildAdminAuthHeaders,
  clearInMemoryAuth,
  fetchAuthConfigResult,
  getCachedAuthAvailable,
  IamApiError,
  isLegacyKeyUsable,
  loginWithPassword,
  parseAuthConfigResponse,
  refreshAccessToken,
  registerAccount,
  resetAuthConfigCacheForTests,
  verifyMfaChallenge,
} from '../../../src/lib/auth.js';

function makeJsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('authAvailability (AT-REL-02)', () => {
  beforeEach(() => {
    resetAuthConfigCacheForTests();
    clearInMemoryAuth('logout');
  });

  afterEach(() => {
    resetAuthConfigCacheForTests();
    clearInMemoryAuth('logout');
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('starts with cached availability = null and becomes true ONLY on HTTP 200 with a valid body', async () => {
    expect(getCachedAuthAvailable()).toBeNull();

    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      makeJsonResponse(200, {
        registrationOpen: true,
        mfaRequiredForAdmins: true,
        legacyAdminKeyEnabled: false,
        accessTtlSeconds: 600,
      }),
    );

    const result = await fetchAuthConfigResult(true, fetchMock);
    expect(result.available).toBe(true);
    expect(result.config).toEqual({
      registrationOpen: true,
      mfaRequiredForAdmins: true,
      legacyAdminKeyEnabled: false,
      accessTtlSeconds: 600,
    });
    expect(getCachedAuthAvailable()).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['HTTP 403 (Nginx deny)', 403],
    ['HTTP 404 (not found)', 404],
    ['HTTP 500 (server error)', 500],
    ['HTTP 502 (bad gateway)', 502],
    ['HTTP 503 (service unavailable)', 503],
    ['HTTP 204 (non-200 2xx)', 204],
  ])('marks auth unavailable on %s', async (_label, status) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(status === 204 ? null : JSON.stringify({ error: 'blocked' }), { status }),
    );

    const result = await fetchAuthConfigResult(true, fetchMock);
    expect(result.available).toBe(false);
    expect(getCachedAuthAvailable()).toBe(false);
    expect(result.config.registrationOpen).toBe(false);
    expect(result.config.legacyAdminKeyEnabled).toBe(false);
  });

  it('marks auth unavailable on network errors', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('Failed to fetch'));

    const result = await fetchAuthConfigResult(true, fetchMock);
    expect(result.available).toBe(false);
    expect(getCachedAuthAvailable()).toBe(false);
  });

  it('marks auth unavailable on HTTP 200 with invalid JSON, HTML fallback, or missing required fields', async () => {
    const htmlFetch = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('<!doctype html><html><body>SPA fallback</body></html>', {
        status: 200,
        headers: { 'Content-Type': 'text/html' },
      }),
    );
    expect((await fetchAuthConfigResult(true, htmlFetch)).available).toBe(false);

    const emptyObjFetch = vi.fn<typeof fetch>().mockResolvedValue(makeJsonResponse(200, {}));
    expect((await fetchAuthConfigResult(true, emptyObjFetch)).available).toBe(false);

    const badShapeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      makeJsonResponse(200, {
        registrationOpen: 'yes',
        legacyAdminKeyEnabled: false,
        accessTtlSeconds: -1,
      }),
    );
    expect((await fetchAuthConfigResult(true, badShapeFetch)).available).toBe(false);

    expect(parseAuthConfigResponse(null)).toBeNull();
    expect(parseAuthConfigResponse([])).toBeNull();
    expect(
      parseAuthConfigResponse({
        registrationOpen: false,
        legacyAdminKeyEnabled: true,
        accessTtlSeconds: 300,
      }),
    ).toEqual({
      registrationOpen: false,
      mfaRequiredForAdmins: false,
      legacyAdminKeyEnabled: true,
      accessTtlSeconds: 300,
    });
  });

  it('never reads sessionStorage legacy key, never attempts refresh, and blocks credential submits when unavailable', async () => {
    const getItemSpy = vi.fn(() => 'super-secret-legacy-key');
    vi.stubGlobal('sessionStorage', {
      getItem: getItemSpy,
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });
    vi.stubGlobal('document', { cookie: 'mt_csrf=csrf-token-value' });

    // Even before config resolves (cachedAuthAvailable === null), never read sessionStorage
    expect(isLegacyKeyUsable()).toBe(false);
    expect(getItemSpy).not.toHaveBeenCalled();

    // Resolve config as 403 -> unavailable
    const configFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response('Forbidden', { status: 403 }));
    const result = await fetchAuthConfigResult(true, configFetch);
    expect(result.available).toBe(false);

    // Must not read sessionStorage or emit x-admin-key
    expect(isLegacyKeyUsable()).toBe(false);
    expect(buildAdminAuthHeaders()).toEqual({});
    expect(getItemSpy).not.toHaveBeenCalled();

    // Must not attempt /api/v1/auth/refresh or credential endpoints even with a csrf cookie
    const globalFetchSpy = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', globalFetchSpy);

    expect(await refreshAccessToken()).toBeNull();
    await expect(
      loginWithPassword({ email: 'a@example.com', password: 'Password1234!' }),
    ).rejects.toBeInstanceOf(IamApiError);
    await expect(
      verifyMfaChallenge({ challengeToken: 'tok', code: '123456' }),
    ).rejects.toBeInstanceOf(IamApiError);
    await expect(
      registerAccount({
        accountType: 'tourist',
        email: 'a@example.com',
        password: 'Password1234!',
        fullName: 'Test User',
      }),
    ).rejects.toBeInstanceOf(IamApiError);
    expect(globalFetchSpy).not.toHaveBeenCalled();
  });

  it('allows legacy key from sessionStorage ONLY when authAvailable === true AND legacyAdminKeyEnabled === true', async () => {
    const getItemSpy = vi.fn(() => 'valid-legacy-key');
    vi.stubGlobal('sessionStorage', {
      getItem: getItemSpy,
      setItem: vi.fn(),
      removeItem: vi.fn(),
    });

    // Available, legacy disabled -> must NOT read sessionStorage
    await fetchAuthConfigResult(
      true,
      vi.fn<typeof fetch>().mockResolvedValue(
        makeJsonResponse(200, {
          registrationOpen: true,
          legacyAdminKeyEnabled: false,
          accessTtlSeconds: 600,
        }),
      ),
    );
    expect(isLegacyKeyUsable()).toBe(false);
    expect(getItemSpy).not.toHaveBeenCalled();

    // Available, legacy enabled -> reads sessionStorage and attaches x-admin-key
    await fetchAuthConfigResult(
      true,
      vi.fn<typeof fetch>().mockResolvedValue(
        makeJsonResponse(200, {
          registrationOpen: true,
          legacyAdminKeyEnabled: true,
          accessTtlSeconds: 600,
        }),
      ),
    );
    expect(isLegacyKeyUsable()).toBe(true);
    expect(buildAdminAuthHeaders()).toEqual({ 'x-admin-key': 'valid-legacy-key' });
    expect(getItemSpy).toHaveBeenCalled();
  });
});
