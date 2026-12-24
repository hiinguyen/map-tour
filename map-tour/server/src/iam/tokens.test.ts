import crypto from 'node:crypto';
import { SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { IamError } from './errors.js';
import {
  generateEd25519PrivateKeyPem,
  loadEd25519KeyMaterialFromPem,
  type LoadedKeyMaterial,
} from './keys.js';
import {
  ACCESS_TOKEN_TYP,
  generateOpaqueToken,
  hashOpaqueToken,
  signAccessToken,
  verifyAccessToken,
} from './tokens.js';

function base64UrlEncode(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

describe('IAM tokens (Ed25519 JWT via jose)', () => {
  let primaryKey: LoadedKeyMaterial;
  let primaryPem: string;
  let otherKey: LoadedKeyMaterial;

  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const issuer = 'map-tour-iam-test';
  const audience = 'map-tour-api-test';

  beforeAll(async () => {
    primaryPem = generateEd25519PrivateKeyPem();
    primaryKey = await loadEd25519KeyMaterialFromPem(primaryPem);
    otherKey = await loadEd25519KeyMaterialFromPem(generateEd25519PrivateKeyPem());
  });

  it('publishes only public JWK fields (no private "d" component)', () => {
    expect(primaryKey.publicJwk.kty).toBe('OKP');
    expect(primaryKey.publicJwk.crv).toBe('Ed25519');
    expect(primaryKey.publicJwk.alg).toBe('EdDSA');
    expect(primaryKey.publicJwk.use).toBe('sig');
    expect(primaryKey.publicJwk.kid).toBe(primaryKey.kid);
    expect('d' in primaryKey.publicJwk).toBe(false);
    expect(JSON.stringify(primaryKey.publicJwk)).not.toContain('"d":');
  });

  it('signs and verifies a valid EdDSA access token', async () => {
    const signed = await signAccessToken({
      userId,
      sessionId,
      roles: ['ROLE_TOURIST'],
      keyMaterial: primaryKey,
      issuer,
      audience,
      ttlSeconds: 600,
    });

    expect(signed.expiresIn).toBe(600);
    const claims = await verifyAccessToken(signed.token, {
      keyMaterial: primaryKey,
      issuer,
      audience,
    });

    expect(claims.sub).toBe(userId);
    expect(claims.sid).toBe(sessionId);
    expect(claims.roles).toEqual(['ROLE_TOURIST']);
    expect(claims.jti).toBe(signed.jti);
    expect(claims.iss).toBe(issuer);
    expect(claims.aud).toBe(audience);
  });

  it('rejects a token signed with a different Ed25519 key', async () => {
    const signed = await signAccessToken({
      userId,
      sessionId,
      roles: ['ROLE_ADMIN'],
      keyMaterial: otherKey,
      issuer,
      audience,
    });

    await expect(
      verifyAccessToken(signed.token, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
  });

  it('rejects an unsigned alg:none token', async () => {
    const now = Math.floor(Date.now() / 1000);
    const header = base64UrlEncode({ alg: 'none', typ: ACCESS_TOKEN_TYP });
    const payload = base64UrlEncode({
      sub: userId,
      sid: sessionId,
      roles: ['ROLE_ADMIN'],
      jti: crypto.randomUUID(),
      iss: issuer,
      aud: audience,
      iat: now,
      nbf: now,
      exp: now + 600,
    });
    const forged = `${header}.${payload}.`;

    await expect(
      verifyAccessToken(forged, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toBeInstanceOf(IamError);
  });

  it('rejects HS256 algorithm-confusion token signed with the Ed25519 public key bytes as secret', async () => {
    const nodePriv = crypto.createPrivateKey({ key: primaryPem, format: 'pem' });
    const publicPem = crypto
      .createPublicKey(nodePriv)
      .export({ type: 'spki', format: 'pem' })
      .toString();

    const now = Math.floor(Date.now() / 1000);
    const confusedToken = await new SignJWT({
      sid: sessionId,
      roles: ['ROLE_ADMIN'],
    })
      .setProtectedHeader({ alg: 'HS256', typ: ACCESS_TOKEN_TYP, kid: primaryKey.kid })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 600)
      .sign(new TextEncoder().encode(publicPem));

    await expect(
      verifyAccessToken(confusedToken, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
  });

  it('rejects expired tokens beyond 30s clock tolerance', async () => {
    const past = Math.floor(Date.now() / 1000) - 120;
    const signed = await signAccessToken({
      userId,
      sessionId,
      roles: ['ROLE_TOURIST'],
      keyMaterial: primaryKey,
      issuer,
      audience,
      ttlSeconds: 60,
      nowSeconds: past,
    });

    await expect(
      verifyAccessToken(signed.token, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
  });

  it('rejects wrong issuer, wrong audience, and wrong typ header', async () => {
    const valid = await signAccessToken({
      userId,
      sessionId,
      roles: ['ROLE_TOURIST'],
      keyMaterial: primaryKey,
      issuer,
      audience,
    });

    await expect(
      verifyAccessToken(valid.token, {
        keyMaterial: primaryKey,
        issuer: 'wrong-issuer',
        audience,
      }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });

    await expect(
      verifyAccessToken(valid.token, {
        keyMaterial: primaryKey,
        issuer,
        audience: 'wrong-audience',
      }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });

    // Token signed with valid key but wrong typ ('JWT' instead of 'at+jwt')
    const now = Math.floor(Date.now() / 1000);
    const wrongTyp = await new SignJWT({ sid: sessionId, roles: ['ROLE_TOURIST'] })
      .setProtectedHeader({ alg: 'EdDSA', typ: 'JWT', kid: primaryKey.kid })
      .setIssuer(issuer)
      .setAudience(audience)
      .setSubject(userId)
      .setJti(crypto.randomUUID())
      .setIssuedAt(now)
      .setNotBefore(now)
      .setExpirationTime(now + 600)
      .sign(primaryKey.privateKey);

    await expect(
      verifyAccessToken(wrongTyp, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
  });

  it('rejects a token with a tampered payload', async () => {
    const valid = await signAccessToken({
      userId,
      sessionId,
      roles: ['ROLE_TOURIST'],
      keyMaterial: primaryKey,
      issuer,
      audience,
    });

    const parts = valid.token.split('.');
    expect(parts).toHaveLength(3);
    const decodedPayload = JSON.parse(
      Buffer.from(parts[1], 'base64url').toString('utf8'),
    ) as Record<string, unknown>;
    decodedPayload.roles = ['ROLE_ADMIN'];
    const tampered = `${parts[0]}.${base64UrlEncode(decodedPayload)}.${parts[2]}`;

    await expect(
      verifyAccessToken(tampered, { keyMaterial: primaryKey, issuer, audience }),
    ).rejects.toMatchObject({ status: 401, code: 'invalid_token' });
  });

  it('generates 256-bit opaque tokens and hashes them to 64 lowercase hex chars', () => {
    const t1 = generateOpaqueToken();
    const t2 = generateOpaqueToken();
    expect(t1).not.toBe(t2);
    expect(t1.length).toBeGreaterThanOrEqual(42);
    const h1 = hashOpaqueToken(t1);
    expect(h1).toMatch(/^[0-9a-f]{64}$/);
    expect(hashOpaqueToken(t1)).toBe(h1);
  });
});
