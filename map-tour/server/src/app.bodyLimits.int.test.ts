import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { pool } from './db.js';
import { env } from './env.js';

describe('JSON body limits and malformed JSON error mapping (D1/D2)', () => {
  let server: http.Server;
  let baseUrl: string;
  let villageId: string;

  function authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      'x-admin-key': env.adminImportKey!,
      ...extra,
    };
  }

  beforeAll(async () => {
    const app = createApp();
    server = await new Promise<http.Server>((resolve, reject) => {
      const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
      srv.on('error', reject);
    });
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    const villageRes = await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY name LIMIT 1');
    villageId = villageRes.rows[0].id;
  });

  afterAll(async () => {
    if (server) {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    }
    await pool.end();
  });

  it('accepts a valid ~700 KB 4.1.4 survey PUT payload on public & admin routes and persists it', async () => {
    const createRes = await fetch(`${baseUrl}/api/public/surveys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        formKey: 'canh_quan',
        villageId,
        title: 'Kiểm thử tải trọng lớn 4.1.4 (~700 KB)',
        contributorName: 'Người dân kiểm thử',
        consent: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as {
      record: { id: string; revision: number };
      token: string;
    };
    const created = createdPayload.record;
    const token = createdPayload.token;

    // Build a valid 4.1.4 payload ~700 KB using geo_points fields (50 items each, <=200 char labels)
    const geoFields = [
      'dia_diem_nha_co',
      'dia_diem_cay',
      'dia_diem_gieng',
      'dia_diem_ho_ao',
      'dia_diem_duong_lang_ao_hang_rao',
      'dia_diem_duong_lang_san_xuat',
      'dia_diem_cong_lang_cay_co_thu_ao',
      'dia_diem_cong_lang_luy_tre_cay_co_thu',
      'dia_diem_dinh_mat_nuoc_cay_co_thu',
      'dia_diem_quan_cay_canh_dong',
      'dia_diem_song_ben_nuoc',
      'dia_diem_song_cau_cay_co_thu',
      'dia_diem_ben_song_cho_cay_co_thu',
    ];
    const answers: Record<string, unknown> = {
      co_dinh: true,
      co_chua: true,
      co_den: true,
      co_mieu: true,
      co_cong_lang: true,
      co_cong_xom: true,
      co_cho: true,
      co_cau_da: true,
      co_ben_thuyen: true,
      duong_ngo_lat_vat_lieu_truyen_thong: true,
    };
    const allGeoKeys = [
      ...geoFields,
      'dia_diem_dinh',
      'dia_diem_chua',
      'dia_diem_den',
      'dia_diem_mieu',
      'dia_diem_cong_lang',
      'dia_diem_cong_xom',
      'dia_diem_cho',
      'dia_diem_cau_da',
      'dia_diem_ben_thuyen',
      'dia_diem_duong_ngo_truyen_thong',
    ];
    // 200 UTF-16 chars of 3-byte Vietnamese UTF-8 characters (~585 bytes/label) across 23 geo_points × 50 items → ≈725 KB valid JSON
    const labelBase = 'ệợữộặẳẵếềểễệớờởỡợứừửữựốồổỗộấầẩẫậ'.repeat(10);
    for (const key of allGeoKeys) {
      answers[key] = Array.from({ length: 50 }, (_, idx) => {
        const suffix = ` #${idx + 1}`;
        return {
          lat: Number((20.82 + idx * 0.0001).toFixed(6)),
          lng: Number((105.81 + idx * 0.0001).toFixed(6)),
          label: `${labelBase.slice(0, 200 - suffix.length)}${suffix}`,
        };
      });
    }

    const publicBodyStr = JSON.stringify({
      revision: created.revision,
      title: 'Kiểm thử tải trọng lớn 4.1.4 (~700 KB)',
      answers,
      restrictedAnswers: {},
    });
    const byteSize = Buffer.byteLength(publicBodyStr, 'utf-8');
    expect(byteSize).toBeGreaterThan(650_000);
    expect(byteSize).toBeLessThan(1_000_000);

    // 1. Public PUT accepts ~700 KB payload
    const publicPutRes = await fetch(`${baseUrl}/api/public/surveys/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-survey-token': token },
      body: publicBodyStr,
    });
    expect(publicPutRes.status).toBe(200);
    const updatedPublic = (await publicPutRes.json()) as { revision: number; answers: Record<string, unknown> };
    expect(updatedPublic.revision).toBe(created.revision + 1);
    expect(Array.isArray(updatedPublic.answers.dia_diem_nha_co)).toBe(true);
    expect((updatedPublic.answers.dia_diem_nha_co as unknown[]).length).toBe(50);

    // 2. Submit and confirm admin PUT also accepts ~700 KB payload on submitted record
    const submitRes = await fetch(`${baseUrl}/api/public/surveys/${created.id}/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-survey-token': token },
      body: JSON.stringify({ revision: updatedPublic.revision }),
    });
    expect(submitRes.status).toBe(200);
    const submitted = (await submitRes.json()) as { revision: number };

    const adminBodyStr = JSON.stringify({
      revision: submitted.revision,
      title: 'Kiểm thử tải trọng lớn 4.1.4 (~700 KB) — quản trị',
      villageId,
      links: {
        heritageBuildingId: null,
        siteId: null,
        intangibleHeritageItemId: null,
        craftProductId: null,
      },
      answers,
      restrictedAnswers: {},
    });
    const putRes = await fetch(`${baseUrl}/api/admin/surveys/${created.id}`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: adminBodyStr,
    });
    expect(putRes.status).toBe(200);
    const updated = (await putRes.json()) as { revision: number; answers: Record<string, unknown> };
    expect(updated.revision).toBe(submitted.revision + 1);

    // Confirm persistence via admin GET
    const getRes = await fetch(`${baseUrl}/api/admin/surveys/${created.id}`, {
      headers: authHeaders(),
    });
    expect(getRes.status).toBe(200);
    const persisted = (await getRes.json()) as { answers: Record<string, unknown> };
    expect((persisted.answers.dia_diem_dinh as unknown[]).length).toBe(50);
  });

  it('rejects a >1 MB survey PUT payload with 413 JSON on both public and admin survey routes', async () => {
    const createRes = await fetch(`${baseUrl}/api/public/surveys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        formKey: 'my_thuat',
        villageId,
        title: 'Kiểm thử vượt quá 1 MB',
        contributorName: 'Người dân kiểm thử',
        consent: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const createdPayload = (await createRes.json()) as {
      record: { id: string; revision: number };
      token: string;
    };
    const created = createdPayload.record;
    const token = createdPayload.token;

    const oversized = JSON.stringify({
      revision: created.revision,
      title: 'Oversized',
      villageId,
      answers: { filler: 'x'.repeat(1_150_000) },
      restrictedAnswers: {},
    });

    const publicRes = await fetch(`${baseUrl}/api/public/surveys/${created.id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'x-survey-token': token },
      body: oversized,
    });
    expect(publicRes.status).toBe(413);
    await expect(publicRes.json()).resolves.toEqual({ error: 'Dữ liệu gửi lên quá lớn.' });

    const adminRes = await fetch(`${baseUrl}/api/admin/surveys/${created.id}`, {
      method: 'PUT',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: oversized,
    });
    expect(adminRes.status).toBe(413);
    await expect(adminRes.json()).resolves.toEqual({ error: 'Dữ liệu gửi lên quá lớn.' });
  });

  it('maps malformed JSON to 400 JSON on public survey, admin survey, and pre-existing admin routes (not 500)', async () => {
    const publicBadRes = await fetch(`${baseUrl}/api/public/surveys`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{bad json',
    });
    expect(publicBadRes.status).toBe(400);
    await expect(publicBadRes.json()).resolves.toEqual({ error: 'Dữ liệu JSON không hợp lệ.' });

    const surveyBadRes = await fetch(`${baseUrl}/api/admin/surveys`, {
      method: 'POST',
      headers: authHeaders({ 'Content-Type': 'application/json' }),
      body: '{bad json',
    });
    expect(surveyBadRes.status).toBe(400);
    await expect(surveyBadRes.json()).resolves.toEqual({ error: 'Dữ liệu JSON không hợp lệ.' });

    const genericBadRes = await fetch(
      `${baseUrl}/api/admin/generic/craft_products/00000000-0000-0000-0000-000000000001`,
      {
        method: 'PATCH',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: '{bad json',
      },
    );
    expect(genericBadRes.status).toBe(400);
    await expect(genericBadRes.json()).resolves.toEqual({ error: 'Dữ liệu JSON không hợp lệ.' });
  });

  it('keeps pre-existing routes working normally and retains their default 100 KB limit', async () => {
    // Pre-existing route works normally
    const entitiesRes = await fetch(`${baseUrl}/api/admin/generic-entities`, {
      headers: authHeaders(),
    });
    expect(entitiesRes.status).toBe(200);
    const entities = (await entitiesRes.json()) as unknown[];
    expect(entities.length).toBeGreaterThan(0);

    // Pre-existing route still rejects >100 KB payload with 413 JSON
    const oversizedGeneric = JSON.stringify({
      fields: { description: 'a'.repeat(150_000) },
    });
    const tooLargeRes = await fetch(
      `${baseUrl}/api/admin/generic/craft_products/00000000-0000-0000-0000-000000000001`,
      {
        method: 'PATCH',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: oversizedGeneric,
      },
    );
    expect(tooLargeRes.status).toBe(413);
    await expect(tooLargeRes.json()).resolves.toEqual({ error: 'Dữ liệu gửi lên quá lớn.' });
  });
});
