import fs from 'node:fs/promises';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { insertMediaAsset } from '../heritageWorks/db/index.js';
import { signMediaToken } from '../heritageWorks/media/signing.js';
import { resolvePrivateMediaPath } from '../heritageWorks/media/storage.js';
import {
  captureHeritageTestSnapshot,
  cleanupHeritageTestArtifacts,
  type HeritageTestCleanupSnapshot,
} from '../heritageWorks/testCleanup.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

function makeMediaForm(buffer: Buffer, fileName: string, mime: string, reason?: string): FormData {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(buffer)], { type: mime }), fileName);
  if (reason) form.append('reason', reason);
  return form;
}

async function createJpegWithExifGps(width: number, height: number, r: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r, g: 140, b: 90 } },
  })
    .jpeg({ quality: 85 })
    .withExif({
      IFD0: {
        Make: 'SyntheticCamera',
        Artist: 'PrivateSurveyor',
      },
      IFD3: {
        GPSLatitudeRef: 'N',
        GPSLongitudeRef: 'E',
      },
    })
    .toBuffer();
}

function createMinimalWavBuffer(durationMs = 500): Buffer {
  const sampleRate = 8000;
  const numChannels = 1;
  const bitsPerSample = 8;
  const byteRate = sampleRate * numChannels * (bitsPerSample / 8);
  const dataSize = Math.round((durationMs / 1000) * byteRate);
  const buf = Buffer.alloc(44 + dataSize);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16); // PCM chunk size
  buf.writeUInt16LE(1, 20); // PCM format
  buf.writeUInt16LE(numChannels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(numChannels * (bitsPerSample / 8), 32);
  buf.writeUInt16LE(bitsPerSample, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataSize, 40);
  buf.fill(128, 44);
  return buf;
}

describe('WP 3.4.6 — Media intake, versions, derivatives, rights, fixity & signed URLs (T09/T26/T29/T30)', () => {
  let ctx: IamTestContext;
  let villageAId: string;
  let villageBId: string;
  let editorTokenA: string;
  let moderatorTokenA: string;
  let ownerToken: string;
  let cleanupSnapshot: HeritageTestCleanupSnapshot;

  beforeAll(async () => {
    cleanupSnapshot = await captureHeritageTestSnapshot(pool);
    ctx = await startIamTestServer(pool);
    const vRes = await pool.query<{ id: string; slug: string }>(
      `SELECT id, slug FROM villages WHERE slug IN ('lang-uoc-le', 'phu-vinh')`,
    );
    const bySlug = new Map(vRes.rows.map((r) => [r.slug, r.id]));
    villageAId = bySlug.get('lang-uoc-le')!;
    villageBId = bySlug.get('phu-vinh')!;

    editorTokenA = (
      await ctx.createUserWithToken({
        prefix: 'med.editor',
        adminGrant: { profileCode: 'DATA_EDITOR', scopeType: 'village', villageIds: [villageAId] },
      })
    ).token;

    moderatorTokenA = (
      await ctx.createUserWithToken({
        prefix: 'med.mod',
        adminGrant: {
          profileCode: 'CONTENT_MODERATOR',
          scopeType: 'village',
          villageIds: [villageAId],
        },
      })
    ).token;

    ownerToken = (
      await ctx.createUserWithToken({
        prefix: 'med.owner',
        adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
      })
    ).token;
  });

  afterAll(async () => {
    await ctx.cleanup();
    const cleaned = await cleanupHeritageTestArtifacts(pool, cleanupSnapshot);
    expect(cleaned.remainingTourismResources).toBe(0);
    await pool.end();
  });

  function uniqueAssetCode(prefix: string, typeTag: 'IMG' | 'PAN' | 'AUD'): string {
    const seq = String(Math.floor(1000 + Math.random() * 8999));
    return `${prefix}-KT-901-GT-${typeTag}-${seq}`;
  }

  it('T09/T26/T30 + EXIF GPS stripping + fixity ok/broken + signed URL delivery (T29)', async () => {
    const asset = await insertMediaAsset(pool, {
      assetCode: uniqueAssetCode('UL', 'IMG'),
      villageId: villageAId,
      mediaType: 'IMAGE',
      availability: 'missing',
    });
    // T30: new asset defaults to rights_status='pending'
    expect(asset.rights_status).toBe('pending');

    // T09: disguised .exe as .jpg rejected with 422 file_signature_mismatch
    const fakeExe = Buffer.from('MZ\x90\x00not-a-real-jpeg', 'latin1');
    const badRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(fakeExe, 'disguised.jpg', 'image/jpeg'),
    });
    expect(badRes.status).toBe(422);
    expect(((await badRes.json()) as { error: { code: string } }).error.code).toBe(
      'file_signature_mismatch',
    );

    // Upload v1 JPEG with embedded EXIF + GPS metadata (1400x700 -> thumb=320, web=1280, large=1400)
    const v1Jpeg = await createJpegWithExifGps(1400, 700, 180);
    const v1Meta = await sharp(v1Jpeg).metadata();
    expect(v1Meta.exif).toBeDefined();

    const up1Res = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(v1Jpeg, 'user-supplied-name.jpg', 'image/jpeg', 'Initial upload'),
    });
    expect(up1Res.status).toBe(201);
    const up1Json = (await up1Res.json()) as {
      asset: {
        assetCode: string;
        currentVersion: number;
        availability: string;
        rightsStatus: string;
        sha256: string;
        width: number;
        height: number;
      };
      version: { version: number; sha256: string };
      derivatives: Array<{ variant: string; width: number; height: number; mime: string }>;
    };
    // Response never leaks storage_key or filesystem paths
    const up1Text = JSON.stringify(up1Json);
    expect(up1Text).not.toContain('storage_key');
    expect(up1Text).not.toContain('storageKey');
    expect(up1Text).not.toContain(env.resourceUploadsDir);

    expect(up1Json.asset.assetCode).toBe(asset.asset_code);
    expect(up1Json.asset.currentVersion).toBe(1);
    expect(up1Json.asset.availability).toBe('available');
    expect(up1Json.asset.rightsStatus).toBe('pending');
    expect(up1Json.asset.width).toBe(1400);
    expect(up1Json.asset.height).toBe(700);
    expect(up1Json.derivatives.map((d) => d.variant).sort()).toEqual(['large', 'thumb', 'web']);
    const thumbDeriv = up1Json.derivatives.find((d) => d.variant === 'thumb')!;
    const webDeriv = up1Json.derivatives.find((d) => d.variant === 'web')!;
    expect(thumbDeriv.width).toBeLessThanOrEqual(320);
    expect(webDeriv.width).toBeLessThanOrEqual(1280);
    expect(thumbDeriv.mime).toBe('image/webp');

    // Verify EXIF/GPS metadata is completely stripped from stored WebP derivatives & file mode is 0600
    const derivRow = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_derivatives WHERE asset_id = $1 AND asset_version = 1 AND variant = 'web'`,
      [asset.id],
    );
    const derivPath = resolvePrivateMediaPath(env.resourceUploadsDir, derivRow.rows[0].storage_key);
    const derivStat = await fs.stat(derivPath);
    expect(derivStat.mode & 0o777).toBe(0o600);
    const derivMeta = await sharp(await fs.readFile(derivPath)).metadata();
    expect(derivMeta.exif).toBeUndefined();
    expect(derivMeta.format).toBe('webp');

    // Capture v1 master file path to prove T26 preserves v1 file on disk after v2 upload
    const v1DbRow = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_asset_versions WHERE asset_id = $1 AND version = 1`,
      [asset.id],
    );
    const v1MasterPath = resolvePrivateMediaPath(env.resourceUploadsDir, v1DbRow.rows[0].storage_key);

    // T26: Upload v2 replacement -> keeps exact asset_code, increments version to 2, v1 row & file preserved
    const v2Jpeg = await createJpegWithExifGps(800, 600, 90);
    const up2Res = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(v2Jpeg, 'replaced.jpg', 'image/jpeg', 'Higher color accuracy'),
    });
    expect(up2Res.status).toBe(201);
    const up2Json = (await up2Res.json()) as {
      asset: { assetCode: string; currentVersion: number; sha256: string };
      version: { version: number };
    };
    expect(up2Json.asset.assetCode).toBe(asset.asset_code);
    expect(up2Json.asset.currentVersion).toBe(2);
    expect(up2Json.version.version).toBe(2);

    const versionsInDb = await pool.query<{ version: number }>(
      'SELECT version FROM media_asset_versions WHERE asset_id = $1 ORDER BY version ASC',
      [asset.id],
    );
    expect(versionsInDb.rows.map((r) => r.version)).toEqual([1, 2]);
    // v1 master file still intact on disk
    expect((await fs.readFile(v1MasterPath)).equals(v1Jpeg)).toBe(true);

    // T30: DATA_EDITOR can edit metadata, CANNOT set rights_status='granted' (403); CONTENT_MODERATOR CAN
    const metaOk = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        title: 'Ảnh tổng hợp đình làng',
        creator: 'Nhóm khảo sát tổng hợp',
        license: 'CC-BY-4.0',
      }),
    });
    expect(metaOk.status).toBe(200);

    const editorGrantDenied = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ rights_status: 'granted' }),
    });
    expect(editorGrantDenied.status).toBe(403);

    const modGrantOk = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ rights_status: 'granted' }),
    });
    expect(modGrantOk.status).toBe(200);
    expect(((await modGrantOk.json()) as { asset: { rightsStatus: string } }).asset.rightsStatus).toBe(
      'granted',
    );

    const modMetaDenied = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${moderatorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Should fail for moderator' }),
    });
    expect(modMetaDenied.status).toBe(403);

    // T29: Signed URL issuance + delivery + ETag/304 + wrong variant 403 + tampered 403
    const signedRes = await fetch(
      `${ctx.baseUrl}/api/v1/media-assets/${asset.id}/signed-url?variant=web&ttl=120`,
      { headers: { Authorization: `Bearer ${editorTokenA}` } },
    );
    expect(signedRes.status).toBe(200);
    const signedJson = (await signedRes.json()) as {
      url: string;
      variant: string;
      version: number;
      ttlSeconds: number;
    };
    expect(signedJson.variant).toBe('web');
    expect(signedJson.version).toBe(2);
    expect(signedJson.url.startsWith('/api/v1/media-files/')).toBe(true);

    const deliverRes = await fetch(`${ctx.baseUrl}${signedJson.url}`);
    expect(deliverRes.status).toBe(200);
    expect(deliverRes.headers.get('content-type')).toBe('image/webp');
    expect(deliverRes.headers.get('x-content-type-options')).toBe('nosniff');
    expect(deliverRes.headers.get('cache-control')).toMatch(/^private, max-age=\d+$/);
    const etag = deliverRes.headers.get('etag');
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);

    // Conditional ETag -> 304 Not Modified
    const notModRes = await fetch(`${ctx.baseUrl}${signedJson.url}`, {
      headers: { 'If-None-Match': etag! },
    });
    expect(notModRes.status).toBe(304);

    // Wrong variant query -> 403
    const wrongVarRes = await fetch(`${ctx.baseUrl}${signedJson.url}?variant=master`);
    expect(wrongVarRes.status).toBe(403);

    // Tampered token -> 403
    const tamperedUrl =
      signedJson.url.slice(0, -1) + (signedJson.url.endsWith('A') ? 'B' : 'A');
    const tamperedRes = await fetch(`${ctx.baseUrl}${tamperedUrl}`);
    expect(tamperedRes.status).toBe(403);

    // Expired token -> 403 signed_url_expired
    const expiredSigned = signMediaToken({
      assetId: asset.id,
      variant: 'web',
      version: 2,
      ttlSeconds: 10,
      nowMs: Date.now() - 60_000,
    });
    const expiredRes = await fetch(`${ctx.baseUrl}${expiredSigned.url}`);
    expect(expiredRes.status).toBe(403);
    expect(((await expiredRes.json()) as { error: { code: string } }).error.code).toBe(
      'signed_url_expired',
    );

    // Production without HERITAGE_MEDIA_SIGNING_KEY fails closed with 503
    const prevNodeEnv = process.env.NODE_ENV;
    const prevKey = process.env.HERITAGE_MEDIA_SIGNING_KEY;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.HERITAGE_MEDIA_SIGNING_KEY;
      const prodNoKeyRes = await fetch(
        `${ctx.baseUrl}/api/v1/media-assets/${asset.id}/signed-url?variant=web`,
        { headers: { Authorization: `Bearer ${editorTokenA}` } },
      );
      expect(prodNoKeyRes.status).toBe(503);
      expect(((await prodNoKeyRes.json()) as { error: { code: string } }).error.code).toBe(
        'signing_key_not_configured',
      );
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevKey === undefined) delete process.env.HERITAGE_MEDIA_SIGNING_KEY;
      else process.env.HERITAGE_MEDIA_SIGNING_KEY = prevKey;
    }

    // Fixity check OK, then corrupt master on disk -> fixity marks availability='broken'
    const fixityOkRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}/fixity`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(fixityOkRes.status).toBe(200);
    expect(await fixityOkRes.json()).toMatchObject({
      ok: true,
      availability: 'available',
      version: 2,
    });

    const v2DbRow = await pool.query<{ storage_key: string }>(
      `SELECT storage_key FROM media_asset_versions WHERE asset_id = $1 AND version = 2`,
      [asset.id],
    );
    const v2MasterPath = resolvePrivateMediaPath(env.resourceUploadsDir, v2DbRow.rows[0].storage_key);
    await fs.appendFile(v2MasterPath, Buffer.from('corrupted-tail'));

    const fixityBrokenRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${asset.id}/fixity`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(fixityBrokenRes.status).toBe(200);
    expect(await fixityBrokenRes.json()).toMatchObject({
      ok: false,
      availability: 'broken',
      reason: 'checksum_mismatch',
    });

    const dbAfterFixity = await pool.query<{ availability: string }>(
      'SELECT availability FROM media_assets WHERE id = $1',
      [asset.id],
    );
    expect(dbAfterFixity.rows[0].availability).toBe('broken');

    // Audit rows recorded for upload_version, update_metadata, update_rights, signed_url, fixity_check
    const auditRows = await pool.query<{ action: string }>(
      `SELECT DISTINCT action FROM iam_audit_events WHERE target_id = $1 AND action LIKE 'heritage_media.%'`,
      [asset.id],
    );
    expect(auditRows.rows.map((r) => r.action).sort()).toEqual([
      'heritage_media.fixity_check',
      'heritage_media.signed_url',
      'heritage_media.update_metadata',
      'heritage_media.update_rights',
      'heritage_media.upload_version',
    ]);
  });

  it('enforces PANORAMA_360 2:1 aspect ratio, streaming audio upload, legacy key 403, and out-of-scope village 404', async () => {
    // Panorama asset in Village A
    const panoAsset = await insertMediaAsset(pool, {
      assetCode: uniqueAssetCode('UL', 'PAN'),
      villageId: villageAId,
      mediaType: 'PANORAMA_360',
      availability: 'missing',
    });

    // Non-2:1 image rejected with 422 panorama_aspect_invalid
    const badPano = await createJpegWithExifGps(400, 300, 120);
    const badPanoRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${panoAsset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(badPano, 'not-pano.jpg', 'image/jpeg'),
    });
    expect(badPanoRes.status).toBe(422);
    expect(((await badPanoRes.json()) as { error: { code: string } }).error.code).toBe(
      'panorama_aspect_invalid',
    );

    // Valid 2:1 image accepted (400x200)
    const okPano = await createJpegWithExifGps(400, 200, 120);
    const okPanoRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${panoAsset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(okPano, 'scene360.jpg', 'image/jpeg'),
    });
    expect(okPanoRes.status).toBe(201);

    // Streaming audio upload (WAV) uses private temp file & computes durationMs
    const audioAsset = await insertMediaAsset(pool, {
      assetCode: uniqueAssetCode('UL', 'AUD'),
      villageId: villageAId,
      mediaType: 'AUDIO',
      availability: 'missing',
    });
    const wavBuf = createMinimalWavBuffer(500);
    const audioRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${audioAsset.id}/versions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${editorTokenA}` },
      body: makeMediaForm(wavBuf, 'narration.wav', 'audio/wav'),
    });
    expect(audioRes.status).toBe(201);
    const audioJson = (await audioRes.json()) as {
      asset: { availability: string; durationMs: number | null; mime: string };
      derivatives: unknown[];
    };
    expect(audioJson.asset.availability).toBe('available');
    expect(audioJson.asset.mime).toBe('audio/wav');
    expect(audioJson.asset.durationMs).toBe(500);
    expect(audioJson.derivatives).toEqual([]);

    // Legacy key rejected with 403 iam_session_required
    const legacyRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${panoAsset.id}/fixity`, {
      headers: { 'x-admin-key': env.adminImportKey! },
    });
    expect(legacyRes.status).toBe(403);
    expect(((await legacyRes.json()) as { error: { code: string } }).error.code).toBe(
      'iam_session_required',
    );

    // Unauthenticated rejected with 401
    const unauthRes = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${panoAsset.id}/fixity`);
    expect(unauthRes.status).toBe(401);

    // Out-of-scope Village B asset returns 404 for Village A editor across all endpoints, while global OWNER gets 200
    const villageBAsset = await insertMediaAsset(pool, {
      assetCode: uniqueAssetCode('PV', 'IMG'),
      villageId: villageBId,
      mediaType: 'IMAGE',
      availability: 'missing',
    });

    const outPatch = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${villageBAsset.id}`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${editorTokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ title: 'Out of scope' }),
    });
    expect(outPatch.status).toBe(404);

    const outFixity = await fetch(`${ctx.baseUrl}/api/v1/media-assets/${villageBAsset.id}/fixity`, {
      headers: { Authorization: `Bearer ${editorTokenA}` },
    });
    expect(outFixity.status).toBe(404);

    const outSigned = await fetch(
      `${ctx.baseUrl}/api/v1/media-assets/${villageBAsset.id}/signed-url?variant=master`,
      { headers: { Authorization: `Bearer ${editorTokenA}` } },
    );
    expect(outSigned.status).toBe(404);

    const ownerFixity = await fetch(
      `${ctx.baseUrl}/api/v1/media-assets/${villageBAsset.id}/fixity`,
      { headers: { Authorization: `Bearer ${ownerToken}` } },
    );
    expect(ownerFixity.status).toBe(200);
  });
});
