import type { Request } from 'express';
import { pool } from '../db.js';
import { isUuid } from '../survey/surveyStorage.js';
import type { ScopeResolution, ScopeResolver } from './authorize.js';

export const anyScopeResolver: ScopeResolver = () => ({ kind: 'any' });

async function resolveVillageIdFromInput(raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  if (isUuid(trimmed)) {
    const res = await pool.query<{ id: string }>('SELECT id FROM villages WHERE id = $1 LIMIT 1', [
      trimmed,
    ]);
    return res.rows[0]?.id ?? null;
  }

  const res = await pool.query<{ id: string }>('SELECT id FROM villages WHERE slug = $1 LIMIT 1', [
    trimmed,
  ]);
  return res.rows[0]?.id ?? null;
}

export function villageParamResolver(paramName: string): ScopeResolver {
  return async (req: Request): Promise<ScopeResolution> => {
    const raw = req.params[paramName];
    const villageId = await resolveVillageIdFromInput(raw);
    if (!villageId) {
      return { kind: 'entity', villageId: null, exists: false };
    }
    return { kind: 'entity', villageId, exists: true };
  };
}

export const siteVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM sites WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export const heritageBuildingVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    `SELECT COALESCE(hb.village_id, s.village_id) AS village_id
       FROM heritage_buildings hb
       LEFT JOIN sites s ON s.heritage_building_id = hb.id
      WHERE hb.id = $1
      LIMIT 1`,
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export const surveyVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM survey_records WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export const surveyUpdateVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity_with_target', currentVillageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM survey_records WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity_with_target', currentVillageId: null, exists: false };
  }
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};
  const hasTargetVillage = 'villageId' in body && body.villageId !== undefined;
  const targetVillageId = hasTargetVillage
    ? await resolveVillageIdFromInput(body.villageId)
    : undefined;
  return {
    kind: 'entity_with_target',
    currentVillageId: res.rows[0].village_id,
    exists: true,
    ...(hasTargetVillage ? { targetVillageId } : {}),
  };
};

export const resourceVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM tourism_resources WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export const resourceUpdateVillageResolver: ScopeResolver = async (req: Request) => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity_with_target', currentVillageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM tourism_resources WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity_with_target', currentVillageId: null, exists: false };
  }
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};
  const hasTargetVillage =
    ('villageId' in body && body.villageId !== undefined) ||
    ('village' in body && body.village !== undefined);
  const targetVillageId = hasTargetVillage
    ? await resolveVillageIdFromInput(body.villageId ?? body.village)
    : undefined;
  return {
    kind: 'entity_with_target',
    currentVillageId: res.rows[0].village_id,
    exists: true,
    ...(hasTargetVillage ? { targetVillageId } : {}),
  };
};

export const createResourceVillageResolver: ScopeResolver = async (req: Request) => {
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};
  const villageId = await resolveVillageIdFromInput(body.villageId ?? body.village);
  return { kind: 'create', villageId };
};

export const registerEntityVillageResolver: ScopeResolver = async (req: Request) => {
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};
  const entityType = typeof body.entityType === 'string' ? body.entityType.trim() : '';
  const entityId = typeof body.entityId === 'string' ? body.entityId.trim() : '';

  if (!isUuid(entityId)) {
    return { kind: 'create', villageId: null };
  }

  let sql: string | null = null;
  switch (entityType) {
    case 'site':
      sql = 'SELECT village_id FROM sites WHERE id = $1 LIMIT 1';
      break;
    case 'heritage_building':
      sql = `SELECT COALESCE(hb.village_id, s.village_id) AS village_id
               FROM heritage_buildings hb
               LEFT JOIN sites s ON s.heritage_building_id = hb.id
              WHERE hb.id = $1
              LIMIT 1`;
      break;
    case 'decorative_art':
      sql = `SELECT COALESCE(hb.village_id, s.village_id) AS village_id
               FROM decorative_art_items dai
               JOIN heritage_buildings hb ON hb.id = dai.building_id
               LEFT JOIN sites s ON s.heritage_building_id = hb.id
              WHERE dai.id = $1
              LIMIT 1`;
      break;
    case 'intangible':
      sql = 'SELECT village_id FROM intangible_heritage_items WHERE id = $1 LIMIT 1';
      break;
    case 'craft_product':
      sql = 'SELECT village_id FROM craft_products WHERE id = $1 LIMIT 1';
      break;
    default:
      return { kind: 'create', villageId: null };
  }

  const res = await pool.query<{ village_id: string | null }>(sql, [entityId]);
  return { kind: 'create', villageId: res.rows[0]?.village_id ?? null };
};
