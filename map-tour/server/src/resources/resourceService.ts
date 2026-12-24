import crypto from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { haversineMeters } from '../lib/geo.js';
import { normalizeNameKey } from '../lib/slugify.js';
import type { FormKey } from '../survey/formTypes.js';
import {
  buildCategoryRef,
  escapeLikePrefix,
  formatCategoryChangeNote,
  getCategoryRootCode,
  isValidCategoryCodeFormat,
  loadResourceCategoryLookup,
  validateCategoryAssignmentSelection,
  type ResourceCategoryNodeDto,
  type ResourceCategoryRefDto,
} from '../survey/resourceCategories.js';
import { ADMIN_ACTOR_LABEL } from '../survey/resourceCategoryAdmin.js';
import {
  isPlainObject,
  moveFile,
  parseRevision,
  SurveyHttpError,
  unlinkQuiet,
  withTransaction,
} from '../survey/surveyCommon.js';
import {
  isUuid,
  readMagicHeader,
  sanitizeOriginalName,
  sniffMagicBytes,
  type SniffedMime,
} from '../survey/surveyStorage.js';
import { validateResourceAttributes } from './resourceAttributes.js';
import { buildResourceMediaFilePath, validateUploadedResourceMedia } from './resourceMedia.js';
import {
  deriveResourceGroupFromSiteCategory,
  isOutsideRedRiverDelta,
  LINKED_ENTITY_TYPE_SET,
  RESOURCE_GROUP_SET,
  RESOURCE_NATURE_SET,
  RESOURCE_STATUS_ACTION_SET,
  RESOURCE_STATUS_SET,
  type DuplicateWarningDto,
  type EntityMediaDto,
  type LinkedEntitySummaryDto,
  type LinkedEntityType,
  type ListResourcesResultDto,
  type ListUnregisteredResultDto,
  type OverridableField,
  type ResourceCategoriesDto,
  type ResourceDetailDto,
  type ResourceEventAction,
  type ResourceEventDto,
  type ResourceGroup,
  type ResourceLinkedSurveyDto,
  type ResourceMediaDto,
  type ResourceNature,
  type ResourceSourceType,
  type ResourceStatus,
  type ResourceStatusAction,
  type ResourceSummaryDto,
  type UnregisteredEntityDto,
} from './resourceTypes.js';

const MAX_NAME_LENGTH = 300;
const MAX_SHORT_DESCRIPTION_LENGTH = 500;
const MAX_DESCRIPTION_LENGTH = 20_000;
const MAX_ADDRESS_LENGTH = 500;
const MAX_SOURCE_NAME_LENGTH = 200;
const MAX_SOURCE_NOTE_LENGTH = 2000;
const MAX_EXTERNAL_REF_LENGTH = 200;
const MAX_REASON_LENGTH = 1000;
const MAX_CAPTION_LENGTH = 200;
const DUPLICATE_RADIUS_METERS = 30;
const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

const STRICT_CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;
const MULTILINE_CONTROL_CHAR_REGEX = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

// Vietnamese diacritic folding strings for SQL translate() fallback on live linked entity names
const VN_DIACRITIC_FROM =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const VN_DIACRITIC_TO =
  'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

const EFFECTIVE_NAME_EXPR =
  'COALESCE(r.name, s.name, hb.name, dai.subject_name, ihi.name, cp.name)';
const EFFECTIVE_SHORT_DESC_EXPR = `COALESCE(
  r.short_description,
  s.short_description,
  left(hb.overall_structure_description, 500),
  left(dai.description, 500),
  left(ihi.uniqueness_description, 500),
  left(COALESCE(cp.product_story, cp.process_description), 500)
)`;
const EFFECTIVE_DESC_EXPR = `COALESCE(
  r.description,
  s.history_culture_note,
  hb.cultural_historical_value,
  hb.overall_structure_description,
  dai.description,
  ihi.uniqueness_description,
  cp.product_story,
  cp.process_description
)`;
const EFFECTIVE_ADDRESS_EXPR = 'COALESCE(r.address_text, hb.address, dai_hb.address)';
const EFFECTIVE_LAT_EXPR =
  'COALESCE(r.position_lat, s.position_lat, hb_s.position_lat, dai_s.position_lat)';
const EFFECTIVE_LNG_EXPR =
  'COALESCE(r.position_lng, s.position_lng, hb_s.position_lng, dai_s.position_lng)';

export const ENTITY_JOINS_SQL = `
  JOIN villages v ON v.id = r.village_id
  LEFT JOIN sites s ON s.id = r.linked_site_id
  LEFT JOIN heritage_buildings hb ON hb.id = r.linked_heritage_building_id
  LEFT JOIN sites hb_s ON hb_s.heritage_building_id = hb.id
  LEFT JOIN decorative_art_items dai ON dai.id = r.linked_decorative_art_item_id
  LEFT JOIN heritage_buildings dai_hb ON dai_hb.id = dai.building_id
  LEFT JOIN sites dai_s ON dai_s.heritage_building_id = dai_hb.id
  LEFT JOIN intangible_heritage_items ihi ON ihi.id = r.linked_intangible_heritage_item_id
  LEFT JOIN craft_products cp ON cp.id = r.linked_craft_product_id
  LEFT JOIN media cover_m ON cover_m.id = r.cover_media_id
`;

export const RESOURCE_SELECT_COLUMNS = `
  r.id, r.code, r.village_id, v.name AS village_name, v.slug AS village_slug,
  r.resource_group,
  r.name AS raw_name,
  r.name_key,
  r.short_description AS raw_short_description,
  r.description AS raw_description,
  r.address_text AS raw_address_text,
  r.position_lat AS raw_position_lat,
  r.position_lng AS raw_position_lng,
  ${EFFECTIVE_NAME_EXPR} AS effective_name,
  ${EFFECTIVE_SHORT_DESC_EXPR} AS effective_short_description,
  ${EFFECTIVE_DESC_EXPR} AS effective_description,
  ${EFFECTIVE_ADDRESS_EXPR} AS effective_address_text,
  ${EFFECTIVE_LAT_EXPR} AS effective_lat,
  ${EFFECTIVE_LNG_EXPR} AS effective_lng,
  r.linked_site_id, s.name AS linked_site_name,
  r.linked_heritage_building_id, hb.name AS linked_hb_name,
  r.linked_decorative_art_item_id, dai.subject_name AS linked_dai_name,
  r.linked_intangible_heritage_item_id, ihi.name AS linked_ihi_name,
  r.linked_craft_product_id, cp.name AS linked_cp_name,
  r.status, r.archived_from_status, r.archive_reason,
  r.source_type, r.source_name, r.source_note, r.external_ref, r.import_batch_id,
  r.attributes, r.attributes_form_version,
  r.cover_media_id, cover_m.url AS cover_url,
  r.revision, r.created_at, r.updated_at
`;

export interface JoinedResourceRow {
  id: string;
  code: string;
  village_id: string;
  village_name: string;
  village_slug: string | null;
  resource_group: ResourceGroup;
  raw_name: string | null;
  name_key: string | null;
  raw_short_description: string | null;
  raw_description: string | null;
  raw_address_text: string | null;
  raw_position_lat: number | null;
  raw_position_lng: number | null;
  effective_name: string | null;
  effective_short_description: string | null;
  effective_description: string | null;
  effective_address_text: string | null;
  effective_lat: number | null;
  effective_lng: number | null;
  linked_site_id: string | null;
  linked_site_name: string | null;
  linked_heritage_building_id: string | null;
  linked_hb_name: string | null;
  linked_decorative_art_item_id: string | null;
  linked_dai_name: string | null;
  linked_intangible_heritage_item_id: string | null;
  linked_ihi_name: string | null;
  linked_craft_product_id: string | null;
  linked_cp_name: string | null;
  status: ResourceStatus;
  archived_from_status: Exclude<ResourceStatus, 'archived'> | null;
  archive_reason: string | null;
  source_type: ResourceSourceType;
  source_name: string | null;
  source_note: string | null;
  external_ref: string | null;
  import_batch_id: string | null;
  attributes: Record<string, unknown>;
  attributes_form_version: string | null;
  cover_media_id: string | null;
  cover_url: string | null;
  revision: number;
  created_at: Date;
  updated_at: Date;
}

interface LockedResourceRow {
  id: string;
  code: string;
  village_id: string;
  resource_group: ResourceGroup;
  name: string | null;
  name_key: string | null;
  short_description: string | null;
  description: string | null;
  address_text: string | null;
  position_lat: number | null;
  position_lng: number | null;
  linked_site_id: string | null;
  linked_heritage_building_id: string | null;
  linked_decorative_art_item_id: string | null;
  linked_intangible_heritage_item_id: string | null;
  linked_craft_product_id: string | null;
  status: ResourceStatus;
  archived_from_status: Exclude<ResourceStatus, 'archived'> | null;
  archive_reason: string | null;
  source_type: ResourceSourceType;
  source_name: string | null;
  source_note: string | null;
  external_ref: string | null;
  attributes: Record<string, unknown>;
  attributes_form_version: string | null;
  cover_media_id: string | null;
  revision: number;
}

interface CategoryAssignmentRow {
  resource_id: string;
  category_code: string;
  is_primary: boolean;
}

interface ResourceEventRow {
  id: string;
  resource_id: string;
  action: ResourceEventAction;
  actor: 'admin';
  request_id: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown> | null;
  note: string | null;
  created_at: Date;
}

function sqlFoldExpr(expr: string): string {
  return `regexp_replace(btrim(translate(lower(${expr}), '${VN_DIACRITIC_FROM}', '${VN_DIACRITIC_TO}')), '\\s+', ' ', 'g')`;
}

function isRowLinked(row: {
  linked_site_id: string | null;
  linked_heritage_building_id: string | null;
  linked_decorative_art_item_id: string | null;
  linked_intangible_heritage_item_id: string | null;
  linked_craft_product_id: string | null;
}): boolean {
  return (
    row.linked_site_id !== null ||
    row.linked_heritage_building_id !== null ||
    row.linked_decorative_art_item_id !== null ||
    row.linked_intangible_heritage_item_id !== null ||
    row.linked_craft_product_id !== null
  );
}

export function extractLinkedEntity(row: JoinedResourceRow): LinkedEntitySummaryDto | null {
  if (row.linked_site_id) {
    return { type: 'site', id: row.linked_site_id, name: row.linked_site_name ?? '' };
  }
  if (row.linked_heritage_building_id) {
    return {
      type: 'heritage_building',
      id: row.linked_heritage_building_id,
      name: row.linked_hb_name ?? '',
    };
  }
  if (row.linked_decorative_art_item_id) {
    return {
      type: 'decorative_art',
      id: row.linked_decorative_art_item_id,
      name: row.linked_dai_name ?? '',
    };
  }
  if (row.linked_intangible_heritage_item_id) {
    return {
      type: 'intangible',
      id: row.linked_intangible_heritage_item_id,
      name: row.linked_ihi_name ?? '',
    };
  }
  if (row.linked_craft_product_id) {
    return {
      type: 'craft_product',
      id: row.linked_craft_product_id,
      name: row.linked_cp_name ?? '',
    };
  }
  return null;
}

function extractOverrides(row: JoinedResourceRow): OverridableField[] {
  if (!isRowLinked(row)) {
    return [];
  }
  const overrides: OverridableField[] = [];
  if (row.raw_name !== null) overrides.push('name');
  if (row.raw_short_description !== null) overrides.push('shortDescription');
  if (row.raw_description !== null) overrides.push('description');
  if (row.raw_address_text !== null) overrides.push('addressText');
  if (row.raw_position_lat !== null && row.raw_position_lng !== null) overrides.push('position');
  return overrides;
}

export function deriveNature(
  resourceGroup: ResourceGroup,
  primaryCode: string | null,
  catByCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
): ResourceNature {
  if (primaryCode) {
    const rootCode = getCategoryRootCode(catByCode, primaryCode);
    if (rootCode === '2') return 'nature';
    if (rootCode !== null) return 'culture';
  }
  return resourceGroup === 'tu_nhien' ? 'nature' : 'culture';
}

function parseSingleLineString(
  raw: unknown,
  field: string,
  label: string,
  maxLen: number,
  required: boolean,
): string | null {
  if (raw === undefined || raw === null) {
    if (required) {
      throw new SurveyHttpError(400, `${label} không được để trống.`, {
        errors: [{ field, code: 'required', message: `${label} không được để trống` }],
      });
    }
    return null;
  }
  if (typeof raw !== 'string') {
    throw new SurveyHttpError(400, `${label} phải là chuỗi văn bản.`, {
      errors: [{ field, code: 'invalid_type', message: `${label} phải là chuỗi văn bản` }],
    });
  }
  if (STRICT_CONTROL_CHAR_REGEX.test(raw)) {
    throw new SurveyHttpError(400, `${label} chứa ký tự điều khiển không hợp lệ.`, {
      errors: [{ field, code: 'invalid_format', message: `${label} chứa ký tự điều khiển không hợp lệ` }],
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (required) {
      throw new SurveyHttpError(400, `${label} không được để trống.`, {
        errors: [{ field, code: 'required', message: `${label} không được để trống` }],
      });
    }
    return null;
  }
  if (trimmed.length > maxLen) {
    throw new SurveyHttpError(400, `${label} không được vượt quá ${maxLen} ký tự.`, {
      errors: [{ field, code: 'too_long', message: `${label} không được vượt quá ${maxLen} ký tự` }],
    });
  }
  return trimmed;
}

function parseMultilineString(
  raw: unknown,
  field: string,
  label: string,
  maxLen: number,
): string | null {
  if (raw === undefined || raw === null) {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new SurveyHttpError(400, `${label} phải là chuỗi văn bản.`, {
      errors: [{ field, code: 'invalid_type', message: `${label} phải là chuỗi văn bản` }],
    });
  }
  if (MULTILINE_CONTROL_CHAR_REGEX.test(raw)) {
    throw new SurveyHttpError(400, `${label} chứa ký tự điều khiển không hợp lệ.`, {
      errors: [{ field, code: 'invalid_format', message: `${label} chứa ký tự điều khiển không hợp lệ` }],
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > maxLen) {
    throw new SurveyHttpError(400, `${label} không được vượt quá ${maxLen} ký tự.`, {
      errors: [{ field, code: 'too_long', message: `${label} không được vượt quá ${maxLen} ký tự` }],
    });
  }
  return trimmed;
}

function parseCoordinatePair(
  rawLat: unknown,
  rawLng: unknown,
): { lat: number | null; lng: number | null } {
  const latEmpty = rawLat === undefined || rawLat === null || rawLat === '';
  const lngEmpty = rawLng === undefined || rawLng === null || rawLng === '';
  if (latEmpty && lngEmpty) {
    return { lat: null, lng: null };
  }
  if (latEmpty || lngEmpty) {
    throw new SurveyHttpError(400, 'Phải cung cấp đồng thời cả vĩ độ và kinh độ.', {
      code: 'invalid_coordinates',
    });
  }
  const lat = typeof rawLat === 'number' ? rawLat : Number(rawLat);
  const lng = typeof rawLng === 'number' ? rawLng : Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new SurveyHttpError(400, 'Toạ độ vĩ độ/kinh độ không phải là số hợp lệ.', {
      code: 'invalid_coordinates',
    });
  }
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new SurveyHttpError(
      400,
      'Toạ độ nằm ngoài phạm vi WGS84 hợp lệ (vĩ độ -90..90, kinh độ -180..180).',
      { code: 'invalid_coordinates' },
    );
  }
  return { lat: lat === 0 ? 0 : lat, lng: lng === 0 ? 0 : lng };
}

function parseResourceGroup(raw: unknown): ResourceGroup {
  if (typeof raw !== 'string' || !RESOURCE_GROUP_SET.has(raw as ResourceGroup)) {
    throw new SurveyHttpError(400, 'Nhóm tài nguyên du lịch không hợp lệ.', {
      code: 'invalid_resource_group',
    });
  }
  return raw as ResourceGroup;
}

function parseOptionalRevision(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    return parseRevision(Number.parseInt(raw.trim(), 10));
  }
  return parseRevision(raw);
}

async function resolveVillageFilter(
  client: Pool | PoolClient,
  rawVillage: string,
): Promise<{ id: string; name: string; slug: string | null } | null> {
  if (isUuid(rawVillage)) {
    const res = await client.query<{ id: string; name: string; slug: string | null }>(
      'SELECT id, name, slug FROM villages WHERE id = $1',
      [rawVillage],
    );
    return res.rows[0] ?? null;
  }
  const res = await client.query<{ id: string; name: string; slug: string | null }>(
    'SELECT id, name, slug FROM villages WHERE slug = $1',
    [rawVillage],
  );
  return res.rows[0] ?? null;
}

async function ensureVillageExists(client: Pool | PoolClient, villageId: unknown): Promise<string> {
  if (!isUuid(villageId)) {
    throw new SurveyHttpError(400, 'Mã làng không hợp lệ.');
  }
  const res = await client.query<{ id: string }>('SELECT id FROM villages WHERE id = $1', [
    villageId,
  ]);
  if (!res.rows[0]) {
    throw new SurveyHttpError(400, 'Làng không tồn tại.');
  }
  return res.rows[0].id;
}

export async function insertResourceEvent(
  client: PoolClient,
  params: {
    resourceId: string;
    action: ResourceEventAction;
    requestId: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    note?: string | null;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO tourism_resource_events
       (resource_id, action, actor, request_id, before, after, note)
     VALUES ($1, $2, 'admin', $3, $4::jsonb, $5::jsonb, $6)`,
    [
      params.resourceId,
      params.action,
      params.requestId,
      params.before ? JSON.stringify(params.before) : null,
      params.after ? JSON.stringify(params.after) : null,
      params.note ?? null,
    ],
  );
}

export async function fetchCategoriesForResources(
  client: Pool | PoolClient,
  resourceIds: readonly string[],
  catLookup: {
    byCode: ReadonlyMap<string, ResourceCategoryNodeDto>;
    orderIndex: ReadonlyMap<string, number>;
  },
): Promise<Map<string, ResourceCategoriesDto>> {
  const result = new Map<string, ResourceCategoriesDto>();
  if (resourceIds.length === 0) return result;

  const res = await client.query<CategoryAssignmentRow>(
    `SELECT resource_id, category_code, is_primary
       FROM tourism_resource_category_assignments
      WHERE resource_id = ANY($1::uuid[])`,
    [[...resourceIds]],
  );

  const secondaryCodesByResource = new Map<string, string[]>();
  const primaryCodeByResource = new Map<string, string>();

  for (const row of res.rows) {
    if (row.is_primary) {
      primaryCodeByResource.set(row.resource_id, row.category_code);
    } else {
      const list = secondaryCodesByResource.get(row.resource_id) ?? [];
      list.push(row.category_code);
      secondaryCodesByResource.set(row.resource_id, list);
    }
  }

  for (const id of resourceIds) {
    const pCode = primaryCodeByResource.get(id) ?? null;
    const sCodes = secondaryCodesByResource.get(id) ?? [];
    sCodes.sort(
      (a, b) =>
        (catLookup.orderIndex.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (catLookup.orderIndex.get(b) ?? Number.MAX_SAFE_INTEGER),
    );
    const primary = pCode ? buildCategoryRef(catLookup.byCode, pCode) : null;
    const secondary = sCodes
      .map((code) => buildCategoryRef(catLookup.byCode, code))
      .filter((ref): ref is ResourceCategoryRefDto => ref !== null);
    result.set(id, { primary, secondary });
  }

  return result;
}

export async function fetchCountsForResources(
  client: Pool | PoolClient,
  resourceIds: readonly string[],
): Promise<{ surveyCounts: Map<string, number>; mediaCounts: Map<string, number> }> {
  const surveyCounts = new Map<string, number>();
  const mediaCounts = new Map<string, number>();
  if (resourceIds.length === 0) return { surveyCounts, mediaCounts };

  const [surveyRes, mediaRes] = await Promise.all([
    client.query<{ resource_id: string; cnt: number }>(
      `SELECT resource_id, COUNT(*)::int AS cnt
         FROM tourism_resource_survey_links
        WHERE resource_id = ANY($1::uuid[])
        GROUP BY resource_id`,
      [[...resourceIds]],
    ),
    client.query<{ owner_entity_id: string; cnt: number }>(
      `SELECT owner_entity_id, COUNT(*)::int AS cnt
         FROM media
        WHERE owner_entity_type = 'tourism_resources'
          AND owner_entity_id = ANY($1::uuid[])
        GROUP BY owner_entity_id`,
      [[...resourceIds]],
    ),
  ]);

  for (const row of surveyRes.rows) {
    surveyCounts.set(row.resource_id, row.cnt);
  }
  for (const row of mediaRes.rows) {
    mediaCounts.set(row.owner_entity_id, row.cnt);
  }
  return { surveyCounts, mediaCounts };
}

function toSummaryDto(
  row: JoinedResourceRow,
  categories: ResourceCategoriesDto,
  catByCode: ReadonlyMap<string, ResourceCategoryNodeDto>,
  surveyCount: number,
  mediaCount: number,
): ResourceSummaryDto {
  const primaryCode = categories.primary?.code ?? null;
  const effectiveLat = row.effective_lat;
  const effectiveLng = row.effective_lng;

  return {
    id: row.id,
    code: row.code,
    villageId: row.village_id,
    villageName: row.village_name,
    villageSlug: row.village_slug,
    resourceGroup: row.resource_group,
    nature: deriveNature(row.resource_group, primaryCode, catByCode),
    name: row.effective_name ?? '',
    shortDescription: row.effective_short_description,
    addressText: row.effective_address_text,
    positionLat: effectiveLat,
    positionLng: effectiveLng,
    coordinateWarning: isOutsideRedRiverDelta(effectiveLat, effectiveLng),
    overrides: extractOverrides(row),
    linkedEntity: extractLinkedEntity(row),
    status: row.status,
    archivedFromStatus: row.archived_from_status,
    archiveReason: row.archive_reason,
    sourceType: row.source_type,
    sourceName: row.source_name,
    externalRef: row.external_ref,
    primaryCategory: categories.primary,
    secondaryCategories: categories.secondary,
    coverMediaId: row.cover_media_id,
    coverUrl: row.cover_url,
    surveyCount,
    mediaCount,
    revision: row.revision,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

async function fetchEntityMediaForResource(
  client: Pool | PoolClient,
  row: JoinedResourceRow,
): Promise<EntityMediaDto[]> {
  let ownerType: string | null = null;
  let ownerId: string | null = null;
  let extraIds: string[] = [];

  if (row.linked_site_id) {
    ownerType = 'sites';
    ownerId = row.linked_site_id;
    const extraRes = await client.query<{
      cover_media_id: string | null;
      panorama_media_id: string | null;
    }>('SELECT cover_media_id, panorama_media_id FROM sites WHERE id = $1', [ownerId]);
    const s = extraRes.rows[0];
    if (s?.cover_media_id) extraIds.push(s.cover_media_id);
    if (s?.panorama_media_id) extraIds.push(s.panorama_media_id);
  } else if (row.linked_heritage_building_id) {
    ownerType = 'heritage_buildings';
    ownerId = row.linked_heritage_building_id;
    const extraRes = await client.query<{ gallery_media_ids: string[] | null }>(
      'SELECT gallery_media_ids FROM heritage_buildings WHERE id = $1',
      [ownerId],
    );
    if (Array.isArray(extraRes.rows[0]?.gallery_media_ids)) {
      extraIds = extraRes.rows[0].gallery_media_ids.filter((v): v is string => typeof v === 'string');
    }
  } else if (row.linked_decorative_art_item_id) {
    ownerType = 'decorative_art_items';
    ownerId = row.linked_decorative_art_item_id;
    const extraRes = await client.query<{ media_ids: string[] | null }>(
      'SELECT media_ids FROM decorative_art_items WHERE id = $1',
      [ownerId],
    );
    if (Array.isArray(extraRes.rows[0]?.media_ids)) {
      extraIds = extraRes.rows[0].media_ids.filter((v): v is string => typeof v === 'string');
    }
  } else if (row.linked_intangible_heritage_item_id) {
    ownerType = 'intangible_heritage_items';
    ownerId = row.linked_intangible_heritage_item_id;
    const extraRes = await client.query<{ media_ids: string[] | null }>(
      'SELECT media_ids FROM intangible_heritage_items WHERE id = $1',
      [ownerId],
    );
    if (Array.isArray(extraRes.rows[0]?.media_ids)) {
      extraIds = extraRes.rows[0].media_ids.filter((v): v is string => typeof v === 'string');
    }
  } else if (row.linked_craft_product_id) {
    ownerType = 'craft_products';
    ownerId = row.linked_craft_product_id;
    const extraRes = await client.query<{ process_media_ids: string[] | null }>(
      'SELECT process_media_ids FROM craft_products WHERE id = $1',
      [ownerId],
    );
    if (Array.isArray(extraRes.rows[0]?.process_media_ids)) {
      extraIds = extraRes.rows[0].process_media_ids.filter((v): v is string => typeof v === 'string');
    }
  }

  if (!ownerType || !ownerId) {
    return [];
  }

  const res = await client.query<{
    id: string;
    kind: string;
    url: string;
    caption: string | null;
    attribution: string | null;
    owner_entity_type: string;
    owner_entity_id: string;
    created_at: Date;
  }>(
    `SELECT id, kind, url, caption, attribution, owner_entity_type, owner_entity_id, created_at
       FROM media
      WHERE (owner_entity_type = $1 AND owner_entity_id = $2)
         OR id = ANY($3::uuid[])
      ORDER BY created_at ASC, id ASC`,
    [ownerType, ownerId, extraIds],
  );

  return res.rows.map((m) => ({
    id: m.id,
    kind: m.kind,
    url: m.url,
    caption: m.caption,
    attribution: m.attribution,
    ownerEntityType: m.owner_entity_type,
    ownerEntityId: m.owner_entity_id,
    readOnly: true,
    createdAt: m.created_at.toISOString(),
  }));
}

export async function findDuplicateResourcesOnClient(
  client: Pool | PoolClient,
  params: {
    name?: string | null;
    villageId?: string | null;
    lat?: number | null;
    lng?: number | null;
    excludeId?: string | null;
  },
): Promise<DuplicateWarningDto[]> {
  const nameKey = params.name ? normalizeNameKey(params.name) : '';
  const hasNameCheck = Boolean(nameKey && params.villageId);
  const hasGeoCheck =
    params.lat !== undefined &&
    params.lat !== null &&
    params.lng !== undefined &&
    params.lng !== null;

  if (!hasNameCheck && !hasGeoCheck) {
    return [];
  }

  const orClauses: string[] = [];
  const sqlParams: unknown[] = [];

  if (hasNameCheck) {
    sqlParams.push(params.villageId);
    const vIdx = sqlParams.length;
    sqlParams.push(nameKey);
    const nkIdx = sqlParams.length;
    orClauses.push(
      `(r.village_id = $${vIdx} AND (r.name_key = $${nkIdx} OR ${sqlFoldExpr(EFFECTIVE_NAME_EXPR)} = $${nkIdx}))`,
    );
  }

  if (hasGeoCheck) {
    const lat = params.lat!;
    const lng = params.lng!;
    // ~55 m bounding box pre-filter; exact <= 30 m haversine evaluated below
    const latDelta = 0.0005;
    const cosLat = Math.max(Math.abs(Math.cos((lat * Math.PI) / 180)), 0.01);
    const lngDelta = 0.0005 / cosLat;

    sqlParams.push(lat - latDelta, lat + latDelta, lng - lngDelta, lng + lngDelta);
    const base = sqlParams.length - 3;
    orClauses.push(
      `(${EFFECTIVE_LAT_EXPR} BETWEEN $${base} AND $${base + 1} AND ${EFFECTIVE_LNG_EXPR} BETWEEN $${base + 2} AND $${base + 3})`,
    );
  }

  const whereParts = [`r.status <> 'archived'`, `(${orClauses.join(' OR ')})`];
  if (params.excludeId) {
    sqlParams.push(params.excludeId);
    whereParts.push(`r.id <> $${sqlParams.length}`);
  }

  const res = await client.query<{
    id: string;
    code: string;
    village_id: string;
    village_name: string;
    status: ResourceStatus;
    effective_name: string | null;
    name_key: string | null;
    effective_lat: number | null;
    effective_lng: number | null;
  }>(
    `SELECT r.id, r.code, r.village_id, v.name AS village_name, r.status,
            ${EFFECTIVE_NAME_EXPR} AS effective_name,
            r.name_key,
            ${EFFECTIVE_LAT_EXPR} AS effective_lat,
            ${EFFECTIVE_LNG_EXPR} AS effective_lng
       FROM tourism_resources r
       ${ENTITY_JOINS_SQL}
      WHERE ${whereParts.join(' AND ')}
      ORDER BY r.updated_at DESC
      LIMIT 50`,
    sqlParams,
  );

  const warnings: DuplicateWarningDto[] = [];
  for (const row of res.rows) {
    const reasons: Array<'same_name' | 'nearby'> = [];
    const candidateName = row.effective_name ?? '';
    const candidateKey = row.name_key ?? normalizeNameKey(candidateName);
    if (hasNameCheck && row.village_id === params.villageId && candidateKey === nameKey) {
      reasons.push('same_name');
    }

    let dist: number | null = null;
    if (hasGeoCheck && row.effective_lat !== null && row.effective_lng !== null) {
      const meters = haversineMeters(
        [params.lat!, params.lng!],
        [row.effective_lat, row.effective_lng],
      );
      if (meters <= DUPLICATE_RADIUS_METERS) {
        reasons.push('nearby');
        dist = Math.round(meters * 10) / 10;
      }
    }

    if (reasons.length > 0) {
      warnings.push({
        id: row.id,
        code: row.code,
        name: candidateName,
        villageId: row.village_id,
        villageName: row.village_name,
        status: row.status,
        reasons,
        distanceMeters: dist,
      });
    }
  }

  return warnings;
}

async function fetchResourceDetailOnClient(
  client: Pool | PoolClient,
  id: string,
  preloadedCatLookup?: {
    byCode: ReadonlyMap<string, ResourceCategoryNodeDto>;
    orderIndex: ReadonlyMap<string, number>;
  },
): Promise<ResourceDetailDto> {
  const rowRes = await client.query<JoinedResourceRow>(
    `SELECT ${RESOURCE_SELECT_COLUMNS}
       FROM tourism_resources r
       ${ENTITY_JOINS_SQL}
      WHERE r.id = $1`,
    [id],
  );
  const row = rowRes.rows[0];
  if (!row) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }

  const catLookup = preloadedCatLookup ?? (await loadResourceCategoryLookup(client));
  const [catMap, ownMediaRes, surveysRes, entityMedia, duplicateWarnings] = await Promise.all([
    fetchCategoriesForResources(client, [row.id], catLookup),
    client.query<{
      id: string;
      kind: string;
      url: string;
      caption: string | null;
      created_at: Date;
    }>(
      `SELECT id, kind, url, caption, created_at
         FROM media
        WHERE owner_entity_type = 'tourism_resources' AND owner_entity_id = $1
        ORDER BY created_at ASC, id ASC`,
      [row.id],
    ),
    client.query<{
      id: string;
      form_key: FormKey;
      title: string;
      status: string;
      village_id: string;
      submitted_at: Date | null;
      reviewed_at: Date | null;
      linked_at: Date;
    }>(
      `SELECT sr.id, sr.form_key, sr.title, sr.status, sr.village_id,
              sr.submitted_at, sr.reviewed_at, l.created_at AS linked_at
         FROM tourism_resource_survey_links l
         JOIN survey_records sr ON sr.id = l.survey_record_id
        WHERE l.resource_id = $1
        ORDER BY l.created_at DESC`,
      [row.id],
    ),
    fetchEntityMediaForResource(client, row),
    findDuplicateResourcesOnClient(client, {
      name: row.effective_name,
      villageId: row.village_id,
      lat: row.effective_lat,
      lng: row.effective_lng,
      excludeId: row.id,
    }),
  ]);

  const categories = catMap.get(row.id) ?? { primary: null, secondary: [] };
  const media: ResourceMediaDto[] = ownMediaRes.rows.map((m) => ({
    id: m.id,
    kind: m.kind,
    url: m.url,
    caption: m.caption,
    isCover: row.cover_media_id === m.id,
    createdAt: m.created_at.toISOString(),
  }));

  const linkedSurveys: ResourceLinkedSurveyDto[] = surveysRes.rows.map((s) => ({
    id: s.id,
    formKey: s.form_key,
    title: s.title,
    status: s.status,
    villageId: s.village_id,
    submittedAt: s.submitted_at ? s.submitted_at.toISOString() : null,
    reviewedAt: s.reviewed_at ? s.reviewed_at.toISOString() : null,
    linkedAt: s.linked_at.toISOString(),
  }));

  const summary = toSummaryDto(row, categories, catLookup.byCode, linkedSurveys.length, media.length);

  return {
    ...summary,
    description: row.effective_description,
    sourceNote: row.source_note,
    importBatchId: row.import_batch_id,
    attributes: row.attributes ?? {},
    attributesFormVersion: row.attributes_form_version,
    categories,
    linkedSurveys,
    media,
    entityMedia,
    duplicateWarnings,
  };
}

async function lockResource(client: PoolClient, id: string): Promise<LockedResourceRow> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }
  const res = await client.query<LockedResourceRow>(
    `SELECT id, code, village_id, resource_group,
            name, name_key, short_description, description, address_text,
            position_lat, position_lng,
            linked_site_id, linked_heritage_building_id, linked_decorative_art_item_id,
            linked_intangible_heritage_item_id, linked_craft_product_id,
            status, archived_from_status, archive_reason,
            source_type, source_name, source_note, external_ref,
            attributes, attributes_form_version, cover_media_id, revision
       FROM tourism_resources
      WHERE id = $1
        FOR UPDATE`,
    [id],
  );
  const row = res.rows[0];
  if (!row) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }
  return row;
}

async function fetchLinkedEntityName(
  client: PoolClient,
  row: LockedResourceRow,
): Promise<string | null> {
  if (row.linked_site_id) {
    const r = await client.query<{ name: string }>('SELECT name FROM sites WHERE id = $1', [
      row.linked_site_id,
    ]);
    return r.rows[0]?.name ?? null;
  }
  if (row.linked_heritage_building_id) {
    const r = await client.query<{ name: string }>(
      'SELECT name FROM heritage_buildings WHERE id = $1',
      [row.linked_heritage_building_id],
    );
    return r.rows[0]?.name ?? null;
  }
  if (row.linked_decorative_art_item_id) {
    const r = await client.query<{ subject_name: string }>(
      'SELECT subject_name FROM decorative_art_items WHERE id = $1',
      [row.linked_decorative_art_item_id],
    );
    return r.rows[0]?.subject_name ?? null;
  }
  if (row.linked_intangible_heritage_item_id) {
    const r = await client.query<{ name: string }>(
      'SELECT name FROM intangible_heritage_items WHERE id = $1',
      [row.linked_intangible_heritage_item_id],
    );
    return r.rows[0]?.name ?? null;
  }
  if (row.linked_craft_product_id) {
    const r = await client.query<{ name: string }>(
      'SELECT name FROM craft_products WHERE id = $1',
      [row.linked_craft_product_id],
    );
    return r.rows[0]?.name ?? null;
  }
  return null;
}

function parseIsoTimestampFilter(raw: string, fieldName: string, endOfDayIfDateOnly: boolean): string {
  const trimmed = raw.trim();
  const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    const check = new Date(Date.UTC(year, month - 1, day));
    if (
      month < 1 ||
      month > 12 ||
      day < 1 ||
      day > 31 ||
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      throw new SurveyHttpError(400, `Tham số ${fieldName} không đúng định dạng ngày.`);
    }
    // Interpret date-only filters as Vietnam calendar days (Asia/Ho_Chi_Minh, UTC+7, no DST)
    const candidate = endOfDayIfDateOnly
      ? `${trimmed}T23:59:59.999+07:00`
      : `${trimmed}T00:00:00.000+07:00`;
    const dt = new Date(candidate);
    if (Number.isNaN(dt.getTime())) {
      throw new SurveyHttpError(400, `Tham số ${fieldName} không đúng định dạng ngày.`);
    }
    return dt.toISOString();
  }
  const dt = new Date(trimmed);
  if (Number.isNaN(dt.getTime())) {
    throw new SurveyHttpError(400, `Tham số ${fieldName} không đúng định dạng ngày/giờ.`);
  }
  return dt.toISOString();
}

function parsePagination(
  rawPage: string | undefined,
  rawPageSize: string | undefined,
  defaultPageSize = DEFAULT_PAGE_SIZE,
  maxPageSize = MAX_PAGE_SIZE,
): { page: number; pageSize: number; offset: number } {
  let page = 1;
  if (rawPage !== undefined && rawPage !== '') {
    if (!/^\d+$/.test(rawPage)) {
      throw new SurveyHttpError(400, 'Tham số page phải là số nguyên >= 1.');
    }
    page = Number.parseInt(rawPage, 10);
    if (page < 1) {
      throw new SurveyHttpError(400, 'Tham số page phải >= 1.');
    }
  }

  let pageSize = defaultPageSize;
  if (rawPageSize !== undefined && rawPageSize !== '') {
    if (!/^\d+$/.test(rawPageSize)) {
      throw new SurveyHttpError(400, `Tham số pageSize phải là số nguyên từ 1 đến ${maxPageSize}.`);
    }
    pageSize = Number.parseInt(rawPageSize, 10);
    if (pageSize < 1 || pageSize > maxPageSize) {
      throw new SurveyHttpError(400, `Tham số pageSize phải từ 1 đến ${maxPageSize}.`);
    }
  }

  return { page, pageSize, offset: (page - 1) * pageSize };
}

export interface ListResourcesFilters {
  q?: string;
  village?: string;
  group?: string;
  category?: string;
  nature?: string;
  status?: string;
  linked?: string;
  updatedFrom?: string;
  updatedTo?: string;
  sort?: string;
  order?: string;
  page?: string;
  pageSize?: string;
  allowedVillageIds?: string[];
}

export interface BuiltResourceListQuery {
  empty: boolean;
  cteSql: string;
  natureJoinSql: string;
  whereSql: string;
  orderBySql: string;
  params: unknown[];
  needsEntityJoinsForCount: boolean;
  sortKey: 'name' | 'updated_at' | 'code';
  orderKey: 'asc' | 'desc';
  resolvedVillage: { id: string; name: string; slug: string | null } | null;
  resolvedGroup: ResourceGroup | null;
  resolvedStatus: ResourceStatus | null;
  resolvedNature: ResourceNature | null;
  resolvedLinked: boolean | null;
  resolvedCategoryCode: string | null;
  resolvedUpdatedFrom: string | null;
  resolvedUpdatedTo: string | null;
  resolvedQ: string | null;
}

/**
 * Shared filter/sort SQL builder for BOTH `GET /api/admin/resources` and
 * `GET /api/admin/resource-exports.xlsx` (single source of truth).
 */
export async function buildResourceListQuery(
  pool: Pool,
  filters: ListResourcesFilters,
): Promise<BuiltResourceListQuery> {
  const sortKey = filters.sort && filters.sort !== '' ? filters.sort : 'updated_at';
  if (sortKey !== 'name' && sortKey !== 'updated_at' && sortKey !== 'code') {
    throw new SurveyHttpError(400, 'Tham số sort chỉ chấp nhận name, updated_at hoặc code.');
  }

  const defaultOrder = sortKey === 'updated_at' ? 'desc' : 'asc';
  const orderKey = filters.order && filters.order !== '' ? filters.order.toLowerCase() : defaultOrder;
  if (orderKey !== 'asc' && orderKey !== 'desc') {
    throw new SurveyHttpError(400, 'Tham số order chỉ chấp nhận asc hoặc desc.');
  }

  const clauses: string[] = [];
  const params: unknown[] = [];
  let resolvedVillage: { id: string; name: string; slug: string | null } | null = null;
  let resolvedGroup: ResourceGroup | null = null;
  let resolvedStatus: ResourceStatus | null = null;
  let resolvedNature: ResourceNature | null = null;
  let resolvedLinked: boolean | null = null;
  let resolvedCategoryCode: string | null = null;
  let resolvedUpdatedFrom: string | null = null;
  let resolvedUpdatedTo: string | null = null;
  let resolvedQ: string | null = null;
  let needsEntityJoinsForCount = false;

  const makeEmpty = (): BuiltResourceListQuery => ({
    empty: true,
    cteSql: '',
    natureJoinSql: '',
    whereSql: '',
    orderBySql: 'r.updated_at DESC, r.code ASC',
    params: [],
    needsEntityJoinsForCount: false,
    sortKey,
    orderKey,
    resolvedVillage,
    resolvedGroup,
    resolvedStatus,
    resolvedNature,
    resolvedLinked,
    resolvedCategoryCode,
    resolvedUpdatedFrom,
    resolvedUpdatedTo,
    resolvedQ,
  });

  if (filters.village !== undefined && filters.village !== '') {
    const resolved = await resolveVillageFilter(pool, filters.village);
    if (!resolved) {
      return makeEmpty();
    }
    resolvedVillage = resolved;
    if (
      filters.allowedVillageIds !== undefined &&
      !filters.allowedVillageIds.includes(resolved.id)
    ) {
      return makeEmpty();
    }
    params.push(resolved.id);
    clauses.push(`r.village_id = $${params.length}`);
  } else if (filters.allowedVillageIds !== undefined) {
    if (filters.allowedVillageIds.length === 0) {
      return makeEmpty();
    }
    params.push(filters.allowedVillageIds);
    clauses.push(`r.village_id = ANY($${params.length}::uuid[])`);
  }

  if (filters.group !== undefined && filters.group !== '') {
    const group = parseResourceGroup(filters.group);
    resolvedGroup = group;
    params.push(group);
    clauses.push(`r.resource_group = $${params.length}`);
  }

  if (filters.status !== undefined && filters.status !== '') {
    if (!RESOURCE_STATUS_SET.has(filters.status as ResourceStatus)) {
      throw new SurveyHttpError(400, 'Trạng thái lọc không hợp lệ.');
    }
    resolvedStatus = filters.status as ResourceStatus;
    params.push(filters.status);
    clauses.push(`r.status = $${params.length}`);
  }

  if (filters.linked !== undefined && filters.linked !== '') {
    if (filters.linked === 'true') {
      resolvedLinked = true;
      clauses.push(
        `num_nonnulls(r.linked_site_id, r.linked_heritage_building_id, r.linked_decorative_art_item_id, r.linked_intangible_heritage_item_id, r.linked_craft_product_id) = 1`,
      );
    } else if (filters.linked === 'false') {
      resolvedLinked = false;
      clauses.push(
        `num_nonnulls(r.linked_site_id, r.linked_heritage_building_id, r.linked_decorative_art_item_id, r.linked_intangible_heritage_item_id, r.linked_craft_product_id) = 0`,
      );
    } else {
      throw new SurveyHttpError(400, 'Tham số linked chỉ chấp nhận true hoặc false.');
    }
  }

  if (filters.category !== undefined && filters.category !== '') {
    if (!isValidCategoryCodeFormat(filters.category)) {
      throw new SurveyHttpError(400, 'Mã danh mục tài nguyên lọc không hợp lệ.');
    }
    resolvedCategoryCode = filters.category;
    const branchRes = await pool.query<{ code: string }>(
      `WITH RECURSIVE branch AS (
         SELECT code
           FROM tourism_resource_categories
          WHERE code = $1
         UNION ALL
         SELECT c.code
           FROM tourism_resource_categories c
           JOIN branch b ON c.parent_code = b.code
       )
       SELECT code FROM branch`,
      [filters.category],
    );
    const branchCodes = branchRes.rows.map((row) => row.code);
    if (branchCodes.length === 0) {
      return makeEmpty();
    }
    params.push(branchCodes);
    const branchParam = params.length;
    clauses.push(
      `EXISTS (
        SELECT 1
          FROM tourism_resource_category_assignments trca
         WHERE trca.resource_id = r.id
           AND trca.category_code = ANY($${branchParam}::text[])
      )`,
    );
  }

  if (filters.nature !== undefined && filters.nature !== '') {
    if (!RESOURCE_NATURE_SET.has(filters.nature as ResourceNature)) {
      throw new SurveyHttpError(400, 'Tham số nature chỉ chấp nhận culture hoặc nature.');
    }
    resolvedNature = filters.nature as ResourceNature;
    params.push(filters.nature);
    const natureParam = params.length;
    clauses.push(
      `(
        CASE
          WHEN pa.category_code IS NOT NULL THEN
            CASE WHEN cr.root_code = '2' THEN 'nature' ELSE 'culture' END
          WHEN r.resource_group = 'tu_nhien' THEN 'nature'
          ELSE 'culture'
        END
      ) = $${natureParam}`,
    );
  }

  if (filters.updatedFrom !== undefined && filters.updatedFrom !== '') {
    const iso = parseIsoTimestampFilter(filters.updatedFrom, 'updatedFrom', false);
    resolvedUpdatedFrom = iso;
    params.push(iso);
    clauses.push(`r.updated_at >= $${params.length}::timestamptz`);
  }

  if (filters.updatedTo !== undefined && filters.updatedTo !== '') {
    const iso = parseIsoTimestampFilter(filters.updatedTo, 'updatedTo', true);
    resolvedUpdatedTo = iso;
    params.push(iso);
    clauses.push(`r.updated_at <= $${params.length}::timestamptz`);
  }

  if (filters.q !== undefined && filters.q.trim() !== '') {
    resolvedQ = filters.q.trim();
    const normalizedQ = normalizeNameKey(filters.q);
    if (normalizedQ.length > 0) {
      needsEntityJoinsForCount = true;
      const pattern = `%${escapeLikePrefix(normalizedQ)}%`;
      params.push(pattern);
      const qParam = params.length;
      clauses.push(
        `(
          COALESCE(r.name_key, '') LIKE $${qParam} ESCAPE '\\'
          OR ${sqlFoldExpr(EFFECTIVE_NAME_EXPR)} LIKE $${qParam} ESCAPE '\\'
          OR lower(r.code) LIKE $${qParam} ESCAPE '\\'
          OR ${sqlFoldExpr(`COALESCE(r.external_ref, '')`)} LIKE $${qParam} ESCAPE '\\'
        )`,
      );
    }
  }

  const cteSql =
    filters.nature !== undefined && filters.nature !== ''
      ? `WITH RECURSIVE cat_roots AS (
           SELECT code, code AS root_code
             FROM tourism_resource_categories
            WHERE parent_code IS NULL
           UNION ALL
           SELECT c.code, cr.root_code
             FROM tourism_resource_categories c
             JOIN cat_roots cr ON c.parent_code = cr.code
         )`
      : '';

  const natureJoinSql =
    filters.nature !== undefined && filters.nature !== ''
      ? `LEFT JOIN tourism_resource_category_assignments pa
           ON pa.resource_id = r.id AND pa.is_primary = true
         LEFT JOIN cat_roots cr
           ON cr.code = pa.category_code`
      : '';

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const direction = orderKey === 'asc' ? 'ASC' : 'DESC';
  const orderBySql =
    sortKey === 'name'
      ? `COALESCE(r.name_key, ${sqlFoldExpr(EFFECTIVE_NAME_EXPR)}) ${direction}, r.code ASC`
      : sortKey === 'code'
        ? `r.code ${direction}`
        : `r.updated_at ${direction}, r.code ASC`;

  return {
    empty: false,
    cteSql,
    natureJoinSql,
    whereSql,
    orderBySql,
    params,
    needsEntityJoinsForCount,
    sortKey,
    orderKey,
    resolvedVillage,
    resolvedGroup,
    resolvedStatus,
    resolvedNature,
    resolvedLinked,
    resolvedCategoryCode,
    resolvedUpdatedFrom,
    resolvedUpdatedTo,
    resolvedQ,
  };
}

export async function listResources(
  pool: Pool,
  filters: ListResourcesFilters,
): Promise<ListResourcesResultDto> {
  const { page, pageSize, offset } = parsePagination(filters.page, filters.pageSize);
  const query = await buildResourceListQuery(pool, filters);
  if (query.empty) {
    return { items: [], total: 0, page, pageSize };
  }

  const countFromJoins = query.needsEntityJoinsForCount ? ENTITY_JOINS_SQL : '';
  const countRes = await pool.query<{ total: number }>(
    `${query.cteSql}
     SELECT COUNT(*)::int AS total
       FROM tourism_resources r
       ${countFromJoins}
       ${query.natureJoinSql}
       ${query.whereSql}`,
    query.params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  if (total === 0) {
    return { items: [], total: 0, page, pageSize };
  }

  const listParams = [...query.params, pageSize, offset];
  const rowsRes = await pool.query<JoinedResourceRow>(
    `${query.cteSql}
     SELECT ${RESOURCE_SELECT_COLUMNS}
       FROM tourism_resources r
       ${ENTITY_JOINS_SQL}
       ${query.natureJoinSql}
       ${query.whereSql}
      ORDER BY ${query.orderBySql}
      LIMIT $${listParams.length - 1}
     OFFSET $${listParams.length}`,
    listParams,
  );

  const ids = rowsRes.rows.map((r) => r.id);
  const catLookup = await loadResourceCategoryLookup(pool);
  const [categoriesByResource, counts] = await Promise.all([
    fetchCategoriesForResources(pool, ids, catLookup),
    fetchCountsForResources(pool, ids),
  ]);

  const items = rowsRes.rows.map((row) =>
    toSummaryDto(
      row,
      categoriesByResource.get(row.id) ?? { primary: null, secondary: [] },
      catLookup.byCode,
      counts.surveyCounts.get(row.id) ?? 0,
      counts.mediaCounts.get(row.id) ?? 0,
    ),
  );

  return { items, total, page, pageSize };
}

export async function getResource(pool: Pool, id: string): Promise<ResourceDetailDto> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }
  return fetchResourceDetailOnClient(pool, id);
}

export async function createResource(
  pool: Pool,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu tạo tài nguyên không hợp lệ.');
  }

  const villageId = await ensureVillageExists(pool, rawInput.villageId);
  const resourceGroup = parseResourceGroup(rawInput.resourceGroup);
  const name = parseSingleLineString(rawInput.name, 'name', 'Tên tài nguyên', MAX_NAME_LENGTH, true)!;
  const shortDescription = parseMultilineString(
    rawInput.shortDescription,
    'shortDescription',
    'Mô tả ngắn',
    MAX_SHORT_DESCRIPTION_LENGTH,
  );
  const description = parseMultilineString(
    rawInput.description,
    'description',
    'Mô tả chi tiết',
    MAX_DESCRIPTION_LENGTH,
  );
  const addressText = parseSingleLineString(
    rawInput.addressText,
    'addressText',
    'Địa chỉ',
    MAX_ADDRESS_LENGTH,
    false,
  );
  const coords = parseCoordinatePair(rawInput.positionLat, rawInput.positionLng);
  const sourceName = parseSingleLineString(
    rawInput.sourceName,
    'sourceName',
    'Tên nguồn dữ liệu',
    MAX_SOURCE_NAME_LENGTH,
    false,
  );
  const sourceNote = parseMultilineString(
    rawInput.sourceNote,
    'sourceNote',
    'Ghi chú nguồn dữ liệu',
    MAX_SOURCE_NOTE_LENGTH,
  );
  const externalRef = parseSingleLineString(
    rawInput.externalRef,
    'externalRef',
    'Mã tham chiếu ngoài',
    MAX_EXTERNAL_REF_LENGTH,
    false,
  );
  const { attributes, attributesFormVersion } = validateResourceAttributes(
    resourceGroup,
    rawInput.attributes,
  );
  const nameKey = normalizeNameKey(name);

  return withTransaction(pool, async (client) => {
    let insertedId: string;
    let insertedCode: string;
    try {
      const insertRes = await client.query<{ id: string; code: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key,
           short_description, description, address_text,
           position_lat, position_lng,
           status, source_type, source_name, source_note, external_ref,
           attributes, attributes_form_version
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'draft', 'manual', $10, $11, $12, $13::jsonb, $14)
         RETURNING id, code`,
        [
          villageId,
          resourceGroup,
          name,
          nameKey,
          shortDescription,
          description,
          addressText,
          coords.lat,
          coords.lng,
          sourceName,
          sourceNote,
          externalRef,
          JSON.stringify(attributes),
          attributesFormVersion,
        ],
      );
      insertedId = insertRes.rows[0].id;
      insertedCode = insertRes.rows[0].code;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new SurveyHttpError(
          409,
          'Đã tồn tại tài nguyên có cùng nguồn dữ liệu và mã tham chiếu ngoài.',
          { code: 'duplicate_external_ref' },
        );
      }
      throw error;
    }

    await insertResourceEvent(client, {
      resourceId: insertedId,
      action: 'created',
      requestId,
      before: null,
      after: {
        code: insertedCode,
        villageId,
        resourceGroup,
        name,
        status: 'draft',
        sourceType: 'manual',
      },
      note: 'Tạo mới tài nguyên du lịch',
    });

    return fetchResourceDetailOnClient(client, insertedId);
  });
}

const LINK_COLUMN_BY_ENTITY_TYPE: Readonly<Record<LinkedEntityType, string>> = {
  site: 'linked_site_id',
  heritage_building: 'linked_heritage_building_id',
  decorative_art: 'linked_decorative_art_item_id',
  intangible: 'linked_intangible_heritage_item_id',
  craft_product: 'linked_craft_product_id',
};

const DEFAULT_GROUP_BY_ENTITY_TYPE: Readonly<
  Record<Exclude<LinkedEntityType, 'site'>, ResourceGroup>
> = {
  heritage_building: 'kien_truc',
  decorative_art: 'my_thuat',
  intangible: 'phi_vat_the',
  craft_product: 'san_pham',
};

export async function registerEntityAsResource(
  pool: Pool,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu đăng ký thực thể không hợp lệ.');
  }

  const rawEntityType = rawInput.entityType;
  if (typeof rawEntityType !== 'string' || !LINKED_ENTITY_TYPE_SET.has(rawEntityType as LinkedEntityType)) {
    throw new SurveyHttpError(400, 'Loại thực thể không hợp lệ.', {
      code: 'invalid_entity_type',
    });
  }
  const entityType = rawEntityType as LinkedEntityType;

  const entityId = rawInput.entityId;
  if (!isUuid(entityId)) {
    throw new SurveyHttpError(400, 'Mã thực thể không hợp lệ.');
  }

  const explicitGroup =
    rawInput.resourceGroup !== undefined && rawInput.resourceGroup !== null && rawInput.resourceGroup !== ''
      ? parseResourceGroup(rawInput.resourceGroup)
      : null;

  const sourceName = parseSingleLineString(
    rawInput.sourceName,
    'sourceName',
    'Tên nguồn dữ liệu',
    MAX_SOURCE_NAME_LENGTH,
    false,
  );
  const sourceNote = parseMultilineString(
    rawInput.sourceNote,
    'sourceNote',
    'Ghi chú nguồn dữ liệu',
    MAX_SOURCE_NOTE_LENGTH,
  );

  return withTransaction(pool, async (client) => {
    let villageId: string | null = null;
    let entityName: string | null = null;
    let derivedGroup: ResourceGroup | null = null;

    if (entityType === 'site') {
      const res = await client.query<{
        id: string;
        village_id: string;
        name: string;
        category: string;
        sub_category: string | null;
      }>('SELECT id, village_id, name, category, sub_category FROM sites WHERE id = $1', [
        entityId,
      ]);
      const row = res.rows[0];
      if (!row) {
        throw new SurveyHttpError(404, 'Không tìm thấy điểm bản đồ cần đăng ký.', {
          code: 'entity_not_found',
        });
      }
      villageId = row.village_id;
      entityName = row.name;
      derivedGroup = deriveResourceGroupFromSiteCategory(row.category, row.sub_category);
    } else if (entityType === 'heritage_building') {
      const res = await client.query<{
        id: string;
        village_id: string | null;
        name: string;
      }>(
        `SELECT hb.id, COALESCE(hb.village_id, s.village_id) AS village_id, hb.name
           FROM heritage_buildings hb
           LEFT JOIN sites s ON s.heritage_building_id = hb.id
          WHERE hb.id = $1`,
        [entityId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new SurveyHttpError(404, 'Không tìm thấy công trình di sản cần đăng ký.', {
          code: 'entity_not_found',
        });
      }
      villageId = row.village_id;
      entityName = row.name;
      derivedGroup = DEFAULT_GROUP_BY_ENTITY_TYPE.heritage_building;
    } else if (entityType === 'decorative_art') {
      const res = await client.query<{
        id: string;
        village_id: string | null;
        subject_name: string;
      }>(
        `SELECT dai.id, COALESCE(hb.village_id, s.village_id) AS village_id, dai.subject_name
           FROM decorative_art_items dai
           JOIN heritage_buildings hb ON hb.id = dai.building_id
           LEFT JOIN sites s ON s.heritage_building_id = hb.id
          WHERE dai.id = $1`,
        [entityId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new SurveyHttpError(404, 'Không tìm thấy đề tài mỹ thuật/hiện vật cần đăng ký.', {
          code: 'entity_not_found',
        });
      }
      villageId = row.village_id;
      entityName = row.subject_name;
      derivedGroup = DEFAULT_GROUP_BY_ENTITY_TYPE.decorative_art;
    } else if (entityType === 'intangible') {
      const res = await client.query<{ id: string; village_id: string; name: string }>(
        'SELECT id, village_id, name FROM intangible_heritage_items WHERE id = $1',
        [entityId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new SurveyHttpError(404, 'Không tìm thấy di sản phi vật thể cần đăng ký.', {
          code: 'entity_not_found',
        });
      }
      villageId = row.village_id;
      entityName = row.name;
      derivedGroup = DEFAULT_GROUP_BY_ENTITY_TYPE.intangible;
    } else {
      const res = await client.query<{ id: string; village_id: string; name: string }>(
        'SELECT id, village_id, name FROM craft_products WHERE id = $1',
        [entityId],
      );
      const row = res.rows[0];
      if (!row) {
        throw new SurveyHttpError(404, 'Không tìm thấy sản phẩm làng nghề cần đăng ký.', {
          code: 'entity_not_found',
        });
      }
      villageId = row.village_id;
      entityName = row.name;
      derivedGroup = DEFAULT_GROUP_BY_ENTITY_TYPE.craft_product;
    }

    if (!villageId) {
      throw new SurveyHttpError(400, 'Thực thể không xác định được làng trực thuộc.');
    }

    const resourceGroup = explicitGroup ?? derivedGroup;
    if (!resourceGroup) {
      throw new SurveyHttpError(
        400,
        'Không thể tự động suy ra nhóm tài nguyên cho điểm bản đồ này; vui lòng chọn resourceGroup.',
        { code: 'resource_group_required' },
      );
    }

    const linkCol = LINK_COLUMN_BY_ENTITY_TYPE[entityType];
    const existingRes = await client.query<{ id: string; code: string }>(
      `SELECT id, code FROM tourism_resources WHERE ${linkCol} = $1`,
      [entityId],
    );
    if (existingRes.rows[0]) {
      throw new SurveyHttpError(
        409,
        `Thực thể này đã được đăng ký quản lý với mã ${existingRes.rows[0].code}.`,
        {
          code: 'entity_already_registered',
          details: {
            existingResourceId: existingRes.rows[0].id,
            existingCode: existingRes.rows[0].code,
          },
        },
      );
    }

    const nameKey = normalizeNameKey(entityName ?? '');
    let insertedId: string;
    let insertedCode: string;
    try {
      const insertRes = await client.query<{ id: string; code: string }>(
        `INSERT INTO tourism_resources (
           village_id, resource_group, name, name_key,
           ${linkCol}, status, source_type, source_name, source_note
         )
         VALUES ($1, $2, NULL, $3, $4, 'draft', 'linked_entity', $5, $6)
         RETURNING id, code`,
        [villageId, resourceGroup, nameKey || null, entityId, sourceName, sourceNote],
      );
      insertedId = insertRes.rows[0].id;
      insertedCode = insertRes.rows[0].code;
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new SurveyHttpError(409, 'Thực thể này đã được đăng ký quản lý.', {
          code: 'entity_already_registered',
        });
      }
      throw error;
    }

    await insertResourceEvent(client, {
      resourceId: insertedId,
      action: 'registered',
      requestId,
      before: null,
      after: {
        code: insertedCode,
        entityType,
        entityId,
        entityName,
        villageId,
        resourceGroup,
        status: 'draft',
      },
      note: `Đăng ký quản lý thực thể có sẵn (${entityType})`,
    });

    return fetchResourceDetailOnClient(client, insertedId);
  });
}

export async function listUnregisteredEntities(
  pool: Pool,
  filters: {
    village?: string;
    entityType?: string;
    q?: string;
    page?: string;
    pageSize?: string;
    allowedVillageIds?: string[];
  },
): Promise<ListUnregisteredResultDto> {
  const { page, pageSize, offset } = parsePagination(filters.page, filters.pageSize, 50, 500);

  let entityTypeFilter: LinkedEntityType | null = null;
  if (filters.entityType !== undefined && filters.entityType !== '') {
    if (!LINKED_ENTITY_TYPE_SET.has(filters.entityType as LinkedEntityType)) {
      throw new SurveyHttpError(400, 'Loại thực thể lọc không hợp lệ.');
    }
    entityTypeFilter = filters.entityType as LinkedEntityType;
  }

  let villageIdFilter: string | null = null;
  if (filters.village !== undefined && filters.village !== '') {
    const resolved = await resolveVillageFilter(pool, filters.village);
    if (!resolved) {
      return { items: [], total: 0, page, pageSize };
    }
    villageIdFilter = resolved.id;
  }

  const params: unknown[] = [];
  const clauses: string[] = [];

  if (villageIdFilter) {
    if (
      filters.allowedVillageIds !== undefined &&
      !filters.allowedVillageIds.includes(villageIdFilter)
    ) {
      return { items: [], total: 0, page, pageSize };
    }
    params.push(villageIdFilter);
    clauses.push(`u.village_id = $${params.length}`);
  } else if (filters.allowedVillageIds !== undefined) {
    if (filters.allowedVillageIds.length === 0) {
      return { items: [], total: 0, page, pageSize };
    }
    params.push(filters.allowedVillageIds);
    clauses.push(`u.village_id = ANY($${params.length}::uuid[])`);
  }
  if (entityTypeFilter) {
    params.push(entityTypeFilter);
    clauses.push(`u.entity_type = $${params.length}`);
  }
  if (filters.q !== undefined && filters.q.trim() !== '') {
    const normalizedQ = normalizeNameKey(filters.q);
    if (normalizedQ.length > 0) {
      params.push(`%${escapeLikePrefix(normalizedQ)}%`);
      clauses.push(`${sqlFoldExpr('u.name')} LIKE $${params.length} ESCAPE '\\'`);
    }
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const unionSql = `
    SELECT 'site'::text AS entity_type, s.id AS entity_id, s.name, s.village_id,
           s.category AS detail, s.sub_category AS sub_detail
      FROM sites s
     WHERE NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_site_id = s.id)
    UNION ALL
    SELECT 'heritage_building'::text AS entity_type, hb.id AS entity_id, hb.name,
           COALESCE(hb.village_id, s.village_id) AS village_id,
           hb."function" AS detail, NULL::text AS sub_detail
      FROM heritage_buildings hb
      LEFT JOIN sites s ON s.heritage_building_id = hb.id
     WHERE COALESCE(hb.village_id, s.village_id) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_heritage_building_id = hb.id)
    UNION ALL
    SELECT 'decorative_art'::text AS entity_type, dai.id AS entity_id, dai.subject_name AS name,
           COALESCE(hb.village_id, s.village_id) AS village_id,
           hb.name AS detail, dai.theme_group AS sub_detail
      FROM decorative_art_items dai
      JOIN heritage_buildings hb ON hb.id = dai.building_id
      LEFT JOIN sites s ON s.heritage_building_id = hb.id
     WHERE COALESCE(hb.village_id, s.village_id) IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_decorative_art_item_id = dai.id)
    UNION ALL
    SELECT 'intangible'::text AS entity_type, ihi.id AS entity_id, ihi.name, ihi.village_id,
           ihi.recognition_level AS detail, NULL::text AS sub_detail
      FROM intangible_heritage_items ihi
     WHERE NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_intangible_heritage_item_id = ihi.id)
    UNION ALL
    SELECT 'craft_product'::text AS entity_type, cp.id AS entity_id, cp.name, cp.village_id,
           cp.product_group AS detail, NULL::text AS sub_detail
      FROM craft_products cp
     WHERE NOT EXISTS (SELECT 1 FROM tourism_resources r WHERE r.linked_craft_product_id = cp.id)
  `;

  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
       FROM (${unionSql}) u
       ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  if (total === 0) {
    return { items: [], total: 0, page, pageSize };
  }

  const listParams = [...params, pageSize, offset];
  const rowsRes = await pool.query<{
    entity_type: LinkedEntityType;
    entity_id: string;
    name: string;
    village_id: string;
    village_name: string;
    village_slug: string | null;
    detail: string | null;
    sub_detail: string | null;
  }>(
    `SELECT u.entity_type, u.entity_id, u.name, u.village_id,
            v.name AS village_name, v.slug AS village_slug,
            u.detail, u.sub_detail
       FROM (${unionSql}) u
       JOIN villages v ON v.id = u.village_id
       ${whereSql}
      ORDER BY v.name ASC, u.entity_type ASC, u.name ASC
      LIMIT $${listParams.length - 1}
     OFFSET $${listParams.length}`,
    listParams,
  );

  const items: UnregisteredEntityDto[] = rowsRes.rows.map((row) => ({
    entityType: row.entity_type,
    entityId: row.entity_id,
    name: row.name,
    villageId: row.village_id,
    villageName: row.village_name,
    villageSlug: row.village_slug,
    suggestedResourceGroup:
      row.entity_type === 'site'
        ? deriveResourceGroupFromSiteCategory(row.detail, row.sub_detail)
        : DEFAULT_GROUP_BY_ENTITY_TYPE[row.entity_type],
    detail: row.detail,
  }));

  return { items, total, page, pageSize };
}

const CLEARABLE_FIELD_ALIASES: Readonly<Record<string, OverridableField>> = {
  name: 'name',
  shortDescription: 'shortDescription',
  short_description: 'shortDescription',
  description: 'description',
  addressText: 'addressText',
  address_text: 'addressText',
  position: 'position',
  positionLat: 'position',
  positionLng: 'position',
  position_lat: 'position',
  position_lng: 'position',
};

export async function patchResource(
  pool: Pool,
  id: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu cập nhật tài nguyên không hợp lệ.');
  }
  const expectedRevision = parseRevision(rawInput.revision);

  const clearFields = new Set<OverridableField>();
  if (rawInput.clear !== undefined) {
    if (!Array.isArray(rawInput.clear)) {
      throw new SurveyHttpError(400, 'Trường clear phải là danh sách tên trường cần xoá ghi đè.');
    }
    for (const item of rawInput.clear) {
      if (typeof item !== 'string' || !CLEARABLE_FIELD_ALIASES[item]) {
        throw new SurveyHttpError(
          400,
          `Trường "${String(item)}" không nằm trong danh sách trường ghi đè có thể xoá.`,
        );
      }
      clearFields.add(CLEARABLE_FIELD_ALIASES[item]);
    }
  }

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);

    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi chỉnh sửa.',
        { code: 'resource_archived' },
      );
    }

    const linked = isRowLinked(existing);
    if (clearFields.size > 0 && !linked) {
      throw new SurveyHttpError(
        400,
        'Chỉ tài nguyên liên kết tới thực thể có sẵn mới dùng được thao tác xoá ghi đè (clear).',
        { code: 'cannot_clear_unlinked' },
      );
    }

    // Check conflicts between `clear` and explicit non-null values in the same request
    if (clearFields.has('name') && rawInput.name !== undefined && rawInput.name !== null) {
      throw new SurveyHttpError(400, 'Không thể vừa xoá ghi đè vừa gán giá trị mới cho trường name.');
    }
    if (
      clearFields.has('shortDescription') &&
      rawInput.shortDescription !== undefined &&
      rawInput.shortDescription !== null
    ) {
      throw new SurveyHttpError(
        400,
        'Không thể vừa xoá ghi đè vừa gán giá trị mới cho trường shortDescription.',
      );
    }
    if (
      clearFields.has('description') &&
      rawInput.description !== undefined &&
      rawInput.description !== null
    ) {
      throw new SurveyHttpError(
        400,
        'Không thể vừa xoá ghi đè vừa gán giá trị mới cho trường description.',
      );
    }
    if (
      clearFields.has('addressText') &&
      rawInput.addressText !== undefined &&
      rawInput.addressText !== null
    ) {
      throw new SurveyHttpError(
        400,
        'Không thể vừa xoá ghi đè vừa gán giá trị mới cho trường addressText.',
      );
    }
    if (
      clearFields.has('position') &&
      ((rawInput.positionLat !== undefined && rawInput.positionLat !== null) ||
        (rawInput.positionLng !== undefined && rawInput.positionLng !== null))
    ) {
      throw new SurveyHttpError(
        400,
        'Không thể vừa xoá ghi đè vừa gán toạ độ mới trong cùng yêu cầu.',
      );
    }

    let nextVillageId = existing.village_id;
    if (rawInput.villageId !== undefined) {
      nextVillageId = await ensureVillageExists(client, rawInput.villageId);
      if (nextVillageId !== existing.village_id) {
        const mismatchSurveys = await client.query<{ cnt: number }>(
          `SELECT COUNT(*)::int AS cnt
             FROM tourism_resource_survey_links l
             JOIN survey_records sr ON sr.id = l.survey_record_id
            WHERE l.resource_id = $1 AND sr.village_id <> $2`,
          [existing.id, nextVillageId],
        );
        if ((mismatchSurveys.rows[0]?.cnt ?? 0) > 0) {
          throw new SurveyHttpError(
            409,
            'Không thể đổi làng vì tài nguyên đang liên kết với hồ sơ khảo sát thuộc làng khác.',
            { code: 'linked_surveys_village_mismatch' },
          );
        }
      }
    }

    const nextGroup: ResourceGroup =
      rawInput.resourceGroup !== undefined
        ? parseResourceGroup(rawInput.resourceGroup)
        : existing.resource_group;

    let nextName = existing.name;
    if (clearFields.has('name')) {
      nextName = null;
    } else if ('name' in rawInput) {
      if (rawInput.name === null) {
        if (!linked) {
          throw new SurveyHttpError(400, 'Tên tài nguyên độc lập không được để trống.');
        }
        nextName = null;
      } else {
        nextName = parseSingleLineString(
          rawInput.name,
          'name',
          'Tên tài nguyên',
          MAX_NAME_LENGTH,
          true,
        );
      }
    }

    let nextNameKey = existing.name_key;
    if (nextName !== existing.name) {
      if (nextName !== null) {
        nextNameKey = normalizeNameKey(nextName);
      } else {
        const entityName = await fetchLinkedEntityName(client, existing);
        nextNameKey = entityName ? normalizeNameKey(entityName) : null;
      }
    }

    let nextShortDesc = existing.short_description;
    if (clearFields.has('shortDescription')) {
      nextShortDesc = null;
    } else if ('shortDescription' in rawInput) {
      nextShortDesc = parseMultilineString(
        rawInput.shortDescription,
        'shortDescription',
        'Mô tả ngắn',
        MAX_SHORT_DESCRIPTION_LENGTH,
      );
    }

    let nextDesc = existing.description;
    if (clearFields.has('description')) {
      nextDesc = null;
    } else if ('description' in rawInput) {
      nextDesc = parseMultilineString(
        rawInput.description,
        'description',
        'Mô tả chi tiết',
        MAX_DESCRIPTION_LENGTH,
      );
    }

    let nextAddress = existing.address_text;
    if (clearFields.has('addressText')) {
      nextAddress = null;
    } else if ('addressText' in rawInput) {
      nextAddress = parseSingleLineString(
        rawInput.addressText,
        'addressText',
        'Địa chỉ',
        MAX_ADDRESS_LENGTH,
        false,
      );
    }

    let nextLat = existing.position_lat;
    let nextLng = existing.position_lng;
    if (clearFields.has('position')) {
      nextLat = null;
      nextLng = null;
    } else if ('positionLat' in rawInput || 'positionLng' in rawInput) {
      const candidateLat = 'positionLat' in rawInput ? rawInput.positionLat : existing.position_lat;
      const candidateLng = 'positionLng' in rawInput ? rawInput.positionLng : existing.position_lng;
      const parsedCoords = parseCoordinatePair(candidateLat, candidateLng);
      nextLat = parsedCoords.lat;
      nextLng = parsedCoords.lng;
    }

    let nextSourceName = existing.source_name;
    if ('sourceName' in rawInput) {
      nextSourceName = parseSingleLineString(
        rawInput.sourceName,
        'sourceName',
        'Tên nguồn dữ liệu',
        MAX_SOURCE_NAME_LENGTH,
        false,
      );
    }

    let nextSourceNote = existing.source_note;
    if ('sourceNote' in rawInput) {
      nextSourceNote = parseMultilineString(
        rawInput.sourceNote,
        'sourceNote',
        'Ghi chú nguồn dữ liệu',
        MAX_SOURCE_NOTE_LENGTH,
      );
    }

    let nextExternalRef = existing.external_ref;
    if ('externalRef' in rawInput) {
      nextExternalRef = parseSingleLineString(
        rawInput.externalRef,
        'externalRef',
        'Mã tham chiếu ngoài',
        MAX_EXTERNAL_REF_LENGTH,
        false,
      );
    }

    let nextAttributes = existing.attributes ?? {};
    let nextAttributesFormVersion = existing.attributes_form_version;
    if ('attributes' in rawInput || nextGroup !== existing.resource_group) {
      const rawAttrs = 'attributes' in rawInput ? rawInput.attributes : existing.attributes;
      const validatedAttrs = validateResourceAttributes(nextGroup, rawAttrs);
      nextAttributes = validatedAttrs.attributes;
      nextAttributesFormVersion = validatedAttrs.attributesFormVersion;
    }

    // Build diff of changed fields
    const beforeDiff: Record<string, unknown> = {};
    const afterDiff: Record<string, unknown> = {};

    const track = (key: string, prevVal: unknown, nextVal: unknown) => {
      if (JSON.stringify(prevVal) !== JSON.stringify(nextVal)) {
        beforeDiff[key] = prevVal;
        afterDiff[key] = nextVal;
      }
    };

    track('villageId', existing.village_id, nextVillageId);
    track('resourceGroup', existing.resource_group, nextGroup);
    track('name', existing.name, nextName);
    track('shortDescription', existing.short_description, nextShortDesc);
    track('description', existing.description, nextDesc);
    track('addressText', existing.address_text, nextAddress);
    track('positionLat', existing.position_lat, nextLat);
    track('positionLng', existing.position_lng, nextLng);
    track('sourceName', existing.source_name, nextSourceName);
    track('sourceNote', existing.source_note, nextSourceNote);
    track('externalRef', existing.external_ref, nextExternalRef);
    track('attributes', existing.attributes ?? {}, nextAttributes);

    if (Object.keys(afterDiff).length === 0) {
      return fetchResourceDetailOnClient(client, existing.id);
    }

    // §2.4: Editing a verified resource demotes it back to pending_review
    let nextStatus: ResourceStatus = existing.status;
    let note: string | null = null;
    if (existing.status === 'verified') {
      nextStatus = 'pending_review';
      beforeDiff.status = 'verified';
      afterDiff.status = 'pending_review';
      note = 'Chỉnh sửa nội dung tài nguyên đã xác minh → chuyển về chờ duyệt';
    }

    try {
      const updRes = await client.query<{ revision: number }>(
        `UPDATE tourism_resources
            SET village_id = $3,
                resource_group = $4,
                name = $5,
                name_key = $6,
                short_description = $7,
                description = $8,
                address_text = $9,
                position_lat = $10,
                position_lng = $11,
                source_name = $12,
                source_note = $13,
                external_ref = $14,
                attributes = $15::jsonb,
                attributes_form_version = $16,
                status = $17,
                revision = revision + 1
          WHERE id = $1 AND revision = $2
         RETURNING revision`,
        [
          existing.id,
          expectedRevision,
          nextVillageId,
          nextGroup,
          nextName,
          nextNameKey,
          nextShortDesc,
          nextDesc,
          nextAddress,
          nextLat,
          nextLng,
          nextSourceName,
          nextSourceNote,
          nextExternalRef,
          JSON.stringify(nextAttributes),
          nextAttributesFormVersion,
          nextStatus,
        ],
      );
      if (!updRes.rows[0]) {
        throw new SurveyHttpError(
          409,
          'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
          { code: 'revision_conflict' },
        );
      }
    } catch (error) {
      if ((error as { code?: string }).code === '23505') {
        throw new SurveyHttpError(
          409,
          'Đã tồn tại tài nguyên có cùng nguồn dữ liệu và mã tham chiếu ngoài.',
          { code: 'duplicate_external_ref' },
        );
      }
      throw error;
    }

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'updated',
      requestId,
      before: beforeDiff,
      after: afterDiff,
      note,
    });

    return fetchResourceDetailOnClient(client, existing.id);
  });
}

export async function transitionResourceStatus(
  pool: Pool,
  id: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu chuyển trạng thái không hợp lệ.');
  }
  const expectedRevision = parseRevision(rawInput.revision);

  const rawAction = rawInput.action;
  if (typeof rawAction !== 'string' || !RESOURCE_STATUS_ACTION_SET.has(rawAction as ResourceStatusAction)) {
    throw new SurveyHttpError(
      400,
      'Hành động chuyển trạng thái không hợp lệ (chỉ chấp nhận submit, return, verify, archive, restore).',
      { code: 'invalid_action' },
    );
  }
  const action = rawAction as ResourceStatusAction;

  const reason = parseMultilineString(rawInput.reason, 'reason', 'Lý do', MAX_REASON_LENGTH);

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);

    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    let nextStatus: ResourceStatus;
    let nextArchivedFrom: Exclude<ResourceStatus, 'archived'> | null = existing.archived_from_status;
    let nextArchiveReason: string | null = existing.archive_reason;
    let eventAction: ResourceEventAction = 'status_changed';

    if (action === 'submit') {
      if (existing.status !== 'draft') {
        throw new SurveyHttpError(
          409,
          `Không thể gửi duyệt từ trạng thái "${existing.status}".`,
          { code: 'invalid_transition', details: { from: existing.status, action } },
        );
      }
      nextStatus = 'pending_review';
    } else if (action === 'return') {
      if (existing.status !== 'pending_review') {
        throw new SurveyHttpError(
          409,
          `Chỉ có thể trả về bản nháp từ trạng thái chờ duyệt (hiện tại: "${existing.status}").`,
          { code: 'invalid_transition', details: { from: existing.status, action } },
        );
      }
      nextStatus = 'draft';
    } else if (action === 'verify') {
      if (existing.status !== 'pending_review') {
        throw new SurveyHttpError(
          409,
          `Chỉ có thể xác minh tài nguyên đang ở trạng thái chờ duyệt (hiện tại: "${existing.status}").`,
          { code: 'invalid_transition', details: { from: existing.status, action } },
        );
      }

      const missing: string[] = [];
      if (!existing.village_id) {
        missing.push('village');
      }
      const effNameRes = await client.query<{ effective_name: string | null }>(
        `SELECT ${EFFECTIVE_NAME_EXPR} AS effective_name
           FROM tourism_resources r
           ${ENTITY_JOINS_SQL}
          WHERE r.id = $1`,
        [existing.id],
      );
      const effectiveName = (effNameRes.rows[0]?.effective_name ?? '').trim();
      if (effectiveName.length === 0) {
        missing.push('name');
      }
      const primaryCatRes = await client.query<{ category_code: string }>(
        `SELECT category_code
           FROM tourism_resource_category_assignments
          WHERE resource_id = $1 AND is_primary = true`,
        [existing.id],
      );
      if (!primaryCatRes.rows[0]) {
        missing.push('primaryCategory');
      }

      if (missing.length > 0) {
        throw new SurveyHttpError(
          400,
          'Tài nguyên chưa đủ điều kiện xác minh (cần có danh mục chính, làng và tên hiệu lực).',
          {
            code: 'verify_requirements',
            details: { missing },
          },
        );
      }

      nextStatus = 'verified';
    } else if (action === 'archive') {
      if (existing.status === 'archived') {
        throw new SurveyHttpError(409, 'Tài nguyên đã ở trạng thái lưu trữ.', {
          code: 'invalid_transition',
          details: { from: existing.status, action },
        });
      }
      if (!reason) {
        throw new SurveyHttpError(400, 'Vui lòng nhập lý do khi lưu trữ tài nguyên.', {
          code: 'archive_reason_required',
        });
      }
      nextStatus = 'archived';
      nextArchivedFrom = existing.status;
      nextArchiveReason = reason;
      eventAction = 'archived';
    } else {
      // restore
      if (existing.status !== 'archived') {
        throw new SurveyHttpError(
          409,
          'Chỉ có thể khôi phục tài nguyên đang ở trạng thái lưu trữ.',
          { code: 'invalid_transition', details: { from: existing.status, action } },
        );
      }
      nextStatus = existing.archived_from_status ?? 'draft';
      nextArchivedFrom = null;
      nextArchiveReason = null;
      eventAction = 'restored';
    }

    const updRes = await client.query<{ revision: number }>(
      `UPDATE tourism_resources
          SET status = $3,
              archived_from_status = $4,
              archive_reason = $5,
              revision = revision + 1
        WHERE id = $1 AND revision = $2
       RETURNING revision`,
      [existing.id, expectedRevision, nextStatus, nextArchivedFrom, nextArchiveReason],
    );
    if (!updRes.rows[0]) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const before: Record<string, unknown> = { status: existing.status };
    const after: Record<string, unknown> = { status: nextStatus };
    if (eventAction === 'archived') {
      after.archivedFromStatus = nextArchivedFrom;
      after.archiveReason = nextArchiveReason;
    } else if (eventAction === 'restored') {
      before.archivedFromStatus = existing.archived_from_status;
      before.archiveReason = existing.archive_reason;
    }

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: eventAction,
      requestId,
      before,
      after,
      note: reason,
    });

    return fetchResourceDetailOnClient(client, existing.id);
  });
}

export async function setResourceCategories(
  pool: Pool,
  id: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu danh mục tài nguyên không hợp lệ.');
  }
  const expectedRevision = parseRevision(rawInput.revision);

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);

    if (existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi phân loại.',
        { code: 'resource_archived' },
      );
    }

    const catLookup = await loadResourceCategoryLookup(client);
    const currentMap = await fetchCategoriesForResources(client, [existing.id], catLookup);
    const currentCategories = currentMap.get(existing.id) ?? { primary: null, secondary: [] };
    const currentPrimaryCode = currentCategories.primary?.code ?? null;
    const currentSecondaryCodes = currentCategories.secondary.map((c) => c.code);
    const currentAssignedCodes = new Set<string>(currentSecondaryCodes);
    if (currentPrimaryCode !== null) {
      currentAssignedCodes.add(currentPrimaryCode);
    }

    const validation = validateCategoryAssignmentSelection(
      catLookup,
      { primary: rawInput.primary, secondary: rawInput.secondary },
      currentAssignedCodes,
      {
        requirePrimary: existing.status === 'verified',
        requirePrimaryFieldMessage:
          'Danh mục chính: tài nguyên đã xác minh không được bỏ trống danh mục chính',
        requirePrimarySummaryMessage:
          'Tài nguyên đã xác minh không được bỏ trống danh mục tài nguyên chính.',
      },
    );

    if (!validation.ok) {
      throw new SurveyHttpError(400, validation.message, {
        code: validation.errorCode,
        errors: validation.errors,
      });
    }

    const isUnchanged =
      currentPrimaryCode === validation.primary &&
      currentSecondaryCodes.length === validation.secondary.length &&
      currentSecondaryCodes.every((code, idx) => code === validation.secondary[idx]);

    if (isUnchanged) {
      return fetchResourceDetailOnClient(client, existing.id, catLookup);
    }

    await client.query(
      'DELETE FROM tourism_resource_category_assignments WHERE resource_id = $1',
      [existing.id],
    );

    if (validation.primary !== null) {
      await client.query(
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, $2, true)`,
        [existing.id, validation.primary],
      );
    }

    for (const secCode of validation.secondary) {
      await client.query(
        `INSERT INTO tourism_resource_category_assignments (resource_id, category_code, is_primary)
         VALUES ($1, $2, false)`,
        [existing.id, secCode],
      );
    }

    const updRes = await client.query<{ revision: number }>(
      `UPDATE tourism_resources
          SET revision = revision + 1
        WHERE id = $1 AND revision = $2
       RETURNING revision`,
      [existing.id, expectedRevision],
    );
    if (!updRes.rows[0]) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }

    const nextPrimaryRef =
      validation.primary !== null ? buildCategoryRef(catLookup.byCode, validation.primary) : null;
    const nextSecondaryRefs = validation.secondary
      .map((code) => buildCategoryRef(catLookup.byCode, code))
      .filter((ref): ref is ResourceCategoryRefDto => ref !== null);

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'categorized',
      requestId,
      before: { primary: currentPrimaryCode, secondary: currentSecondaryCodes },
      after: { primary: validation.primary, secondary: validation.secondary },
      note: formatCategoryChangeNote(nextPrimaryRef, nextSecondaryRefs),
    });

    return fetchResourceDetailOnClient(client, existing.id, catLookup);
  });
}

export async function linkSurveyToResource(
  pool: Pool,
  id: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu liên kết hồ sơ khảo sát không hợp lệ.');
  }

  const surveyId = rawInput.surveyId ?? rawInput.surveyRecordId;
  if (!isUuid(surveyId)) {
    throw new SurveyHttpError(400, 'Mã hồ sơ khảo sát không hợp lệ.');
  }
  const expectedRevision = parseOptionalRevision(rawInput.revision);

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi liên kết hồ sơ khảo sát.',
        { code: 'resource_archived' },
      );
    }

    const surveyRes = await client.query<{
      id: string;
      village_id: string;
      status: string;
      title: string;
    }>('SELECT id, village_id, status, title FROM survey_records WHERE id = $1', [surveyId]);
    const survey = surveyRes.rows[0];
    if (!survey) {
      throw new SurveyHttpError(404, 'Không tìm thấy hồ sơ khảo sát.', {
        code: 'survey_not_found',
      });
    }

    if (survey.status !== 'approved') {
      throw new SurveyHttpError(
        400,
        'Chỉ được liên kết hồ sơ khảo sát đã duyệt (status = approved).',
        { code: 'survey_not_linkable', details: { reason: 'not_approved', surveyStatus: survey.status } },
      );
    }
    if (survey.village_id !== existing.village_id) {
      throw new SurveyHttpError(
        400,
        'Chỉ được liên kết hồ sơ khảo sát thuộc cùng làng với tài nguyên.',
        { code: 'survey_not_linkable', details: { reason: 'different_village' } },
      );
    }

    const dupRes = await client.query<{ resource_id: string }>(
      `SELECT resource_id
         FROM tourism_resource_survey_links
        WHERE resource_id = $1 AND survey_record_id = $2`,
      [existing.id, survey.id],
    );
    if (dupRes.rows[0]) {
      throw new SurveyHttpError(409, 'Hồ sơ khảo sát này đã được liên kết với tài nguyên.', {
        code: 'survey_already_linked',
      });
    }

    await client.query(
      `INSERT INTO tourism_resource_survey_links (resource_id, survey_record_id)
       VALUES ($1, $2)`,
      [existing.id, survey.id],
    );

    await client.query('UPDATE tourism_resources SET revision = revision + 1 WHERE id = $1', [
      existing.id,
    ]);

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'survey_linked',
      requestId,
      before: null,
      after: { surveyRecordId: survey.id, title: survey.title },
      note: `Liên kết hồ sơ khảo sát: ${survey.title}`,
    });

    return fetchResourceDetailOnClient(client, existing.id);
  });
}

export async function unlinkSurveyFromResource(
  pool: Pool,
  id: string,
  surveyId: string,
  rawRevision: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isUuid(surveyId)) {
    throw new SurveyHttpError(404, 'Không tìm thấy liên kết hồ sơ khảo sát.');
  }
  const expectedRevision = parseOptionalRevision(rawRevision);

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi gỡ liên kết hồ sơ khảo sát.',
        { code: 'resource_archived' },
      );
    }

    const delRes = await client.query<{ survey_record_id: string }>(
      `DELETE FROM tourism_resource_survey_links
        WHERE resource_id = $1 AND survey_record_id = $2
       RETURNING survey_record_id`,
      [existing.id, surveyId],
    );
    if (!delRes.rows[0]) {
      throw new SurveyHttpError(404, 'Không tìm thấy liên kết hồ sơ khảo sát trên tài nguyên này.');
    }

    await client.query('UPDATE tourism_resources SET revision = revision + 1 WHERE id = $1', [
      existing.id,
    ]);

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'survey_unlinked',
      requestId,
      before: { surveyRecordId: surveyId },
      after: null,
      note: 'Gỡ liên kết hồ sơ khảo sát',
    });

    return fetchResourceDetailOnClient(client, existing.id);
  });
}

export async function addResourceMedia(
  pool: Pool,
  resourceUploadsDir: string,
  id: string,
  params: {
    tempFilePath: string;
    originalName: string;
    declaredMime: string;
    sizeBytes: number;
    caption?: unknown;
    revision?: unknown;
  },
  requestId: string,
): Promise<{ media: ResourceMediaDto; revision: number }> {
  let finalPath: string | null = null;
  const expectedRevision = parseOptionalRevision(params.revision);
  const customCaption = parseSingleLineString(
    params.caption,
    'caption',
    'Chú thích tệp',
    MAX_CAPTION_LENGTH,
    false,
  );

  try {
    const headerBytes = await readMagicHeader(params.tempFilePath);
    const check = validateUploadedResourceMedia({
      originalName: params.originalName,
      declaredMime: params.declaredMime,
      sizeBytes: params.sizeBytes,
      headerBytes,
    });
    if (!check.ok) {
      throw new SurveyHttpError(check.status, check.error, { code: check.code });
    }

    const result = await withTransaction(pool, async (client) => {
      const existing = await lockResource(client, id);
      if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
        throw new SurveyHttpError(
          409,
          'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
          { code: 'revision_conflict' },
        );
      }
      if (existing.status === 'archived') {
        throw new SurveyHttpError(
          409,
          'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi thêm ảnh/minh chứng.',
          { code: 'resource_archived' },
        );
      }

      const mediaId = crypto.randomUUID();
      const url = `/api/admin/resources/${existing.id}/media/${mediaId}/file`;
      const caption = customCaption ?? sanitizeOriginalName(params.originalName);

      const mediaInsert = await client.query<{ created_at: Date }>(
        `INSERT INTO media (id, url, kind, caption, owner_entity_type, owner_entity_id)
         VALUES ($1, $2, $3, $4, 'tourism_resources', $5)
         RETURNING created_at`,
        [mediaId, url, check.mediaKind, caption, existing.id],
      );

      const updRes = await client.query<{ revision: number }>(
        `UPDATE tourism_resources
            SET revision = revision + 1
          WHERE id = $1
         RETURNING revision`,
        [existing.id],
      );

      await insertResourceEvent(client, {
        resourceId: existing.id,
        action: 'media_added',
        requestId,
        before: null,
        after: { mediaId, url, kind: check.mediaKind, caption },
        note: `Thêm tệp minh chứng: ${caption}`,
      });

      const destPath = buildResourceMediaFilePath(resourceUploadsDir, existing.id, mediaId);
      await moveFile(params.tempFilePath, destPath);
      finalPath = destPath;

      return {
        media: {
          id: mediaId,
          kind: check.mediaKind,
          url,
          caption,
          isCover: false,
          createdAt: mediaInsert.rows[0].created_at.toISOString(),
        },
        revision: updRes.rows[0].revision,
      };
    });

    return result;
  } catch (error) {
    await unlinkQuiet(finalPath);
    throw error;
  } finally {
    await unlinkQuiet(params.tempFilePath);
  }
}

export async function getResourceMediaFile(
  pool: Pool,
  resourceUploadsDir: string,
  params: { resourceId: string; mediaId: string },
): Promise<{ filePath: string; contentType: SniffedMime; caption: string | null }> {
  if (!isUuid(params.resourceId) || !isUuid(params.mediaId)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
  }

  const res = await pool.query<{ id: string; kind: string; caption: string | null }>(
    `SELECT id, kind, caption
       FROM media
      WHERE id = $1 AND owner_entity_type = 'tourism_resources' AND owner_entity_id = $2`,
    [params.mediaId, params.resourceId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng.');
  }

  const filePath = buildResourceMediaFilePath(
    resourceUploadsDir,
    params.resourceId,
    params.mediaId,
  );
  let headerBytes: Buffer;
  try {
    headerBytes = await readMagicHeader(filePath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new SurveyHttpError(404, 'Không tìm thấy tệp minh chứng trên đĩa.');
    }
    throw error;
  }

  const contentType = sniffMagicBytes(headerBytes);
  if (!contentType) {
    throw new SurveyHttpError(500, 'Tệp minh chứng trên đĩa không hợp lệ.');
  }

  return { filePath, contentType, caption: row.caption };
}

export async function removeResourceMedia(
  pool: Pool,
  resourceUploadsDir: string,
  id: string,
  mediaId: string,
  rawRevision: unknown,
  requestId: string,
): Promise<{ revision: number }> {
  if (!isUuid(mediaId)) {
    throw new SurveyHttpError(404, 'Không tìm thấy ảnh/tệp minh chứng.');
  }
  const expectedRevision = parseOptionalRevision(rawRevision);

  const deleted = await withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi gỡ ảnh/minh chứng.',
        { code: 'resource_archived' },
      );
    }

    const delRes = await client.query<{
      id: string;
      url: string;
      kind: string;
      caption: string | null;
    }>(
      `DELETE FROM media
        WHERE id = $1 AND owner_entity_type = 'tourism_resources' AND owner_entity_id = $2
       RETURNING id, url, kind, caption`,
      [mediaId, existing.id],
    );
    const row = delRes.rows[0];
    if (!row) {
      // Distinguish read-only linked entity media from genuinely missing media
      const anyMedia = await client.query<{ owner_entity_type: string; owner_entity_id: string }>(
        'SELECT owner_entity_type, owner_entity_id FROM media WHERE id = $1',
        [mediaId],
      );
      if (anyMedia.rows[0] && anyMedia.rows[0].owner_entity_type !== 'tourism_resources') {
        throw new SurveyHttpError(
          403,
          'Ảnh/tệp thuộc thực thể gốc chỉ đọc, không thể xoá từ sổ đăng ký tài nguyên.',
          { code: 'entity_media_readonly' },
        );
      }
      throw new SurveyHttpError(404, 'Không tìm thấy ảnh/tệp minh chứng thuộc tài nguyên này.');
    }

    const updRes = await client.query<{ revision: number }>(
      `UPDATE tourism_resources
          SET revision = revision + 1
        WHERE id = $1
       RETURNING revision`,
      [existing.id],
    );

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'media_removed',
      requestId,
      before: { mediaId: row.id, url: row.url, kind: row.kind, caption: row.caption },
      after: null,
      note: row.caption ? `Gỡ tệp minh chứng: ${row.caption}` : 'Gỡ tệp minh chứng',
    });

    return { resourceId: existing.id, mediaId: row.id, revision: updRes.rows[0].revision };
  });

  // Delete private file on disk after transaction commits
  const filePath = buildResourceMediaFilePath(
    resourceUploadsDir,
    deleted.resourceId,
    deleted.mediaId,
  );
  await unlinkQuiet(filePath);

  return { revision: deleted.revision };
}

export async function setResourceCover(
  pool: Pool,
  id: string,
  rawInput: unknown,
  requestId: string,
): Promise<ResourceDetailDto> {
  if (!isPlainObject(rawInput)) {
    throw new SurveyHttpError(400, 'Dữ liệu chọn ảnh đại diện không hợp lệ.');
  }
  const expectedRevision = parseOptionalRevision(rawInput.revision);
  const rawMediaId = rawInput.mediaId;

  let nextCoverId: string | null = null;
  if (rawMediaId !== null && rawMediaId !== undefined && rawMediaId !== '') {
    if (!isUuid(rawMediaId)) {
      throw new SurveyHttpError(400, 'Mã ảnh đại diện không hợp lệ.');
    }
    nextCoverId = rawMediaId;
  }

  return withTransaction(pool, async (client) => {
    const existing = await lockResource(client, id);
    if (expectedRevision !== undefined && existing.revision !== expectedRevision) {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đã được cập nhật bởi phiên làm việc khác. Vui lòng tải lại.',
        { code: 'revision_conflict' },
      );
    }
    if (existing.status === 'archived') {
      throw new SurveyHttpError(
        409,
        'Tài nguyên đang ở trạng thái lưu trữ; hãy khôi phục trước khi chọn ảnh đại diện.',
        { code: 'resource_archived' },
      );
    }

    if (nextCoverId !== null) {
      // Must belong to this resource's own media OR its linked entity media, and must be an image
      const ownRes = await client.query<{ id: string; kind: string }>(
        `SELECT id, kind
           FROM media
          WHERE id = $1 AND owner_entity_type = 'tourism_resources' AND owner_entity_id = $2`,
        [nextCoverId, existing.id],
      );
      let candidate = ownRes.rows[0];

      if (!candidate && isRowLinked(existing)) {
        const joinedRes = await client.query<JoinedResourceRow>(
          `SELECT ${RESOURCE_SELECT_COLUMNS}
             FROM tourism_resources r
             ${ENTITY_JOINS_SQL}
            WHERE r.id = $1`,
          [existing.id],
        );
        if (joinedRes.rows[0]) {
          const entityMedia = await fetchEntityMediaForResource(client, joinedRes.rows[0]);
          const found = entityMedia.find((m) => m.id === nextCoverId);
          if (found) {
            candidate = { id: found.id, kind: found.kind };
          }
        }
      }

      if (!candidate) {
        throw new SurveyHttpError(404, 'Không tìm thấy ảnh thuộc tài nguyên này để đặt làm ảnh đại diện.');
      }
      if (candidate.kind !== 'anh' && candidate.kind !== 'panorama') {
        throw new SurveyHttpError(
          400,
          'Chỉ có thể chọn tệp ảnh (JPG, PNG, WEBP) làm ảnh đại diện, không chọn tệp tài liệu PDF.',
          { code: 'invalid_cover_media' },
        );
      }
    }

    if (existing.cover_media_id === nextCoverId) {
      return fetchResourceDetailOnClient(client, existing.id);
    }

    await client.query(
      `UPDATE tourism_resources
          SET cover_media_id = $2,
              revision = revision + 1
        WHERE id = $1`,
      [existing.id, nextCoverId],
    );

    await insertResourceEvent(client, {
      resourceId: existing.id,
      action: 'updated',
      requestId,
      before: { coverMediaId: existing.cover_media_id },
      after: { coverMediaId: nextCoverId },
      note: nextCoverId ? 'Cập nhật ảnh đại diện tài nguyên' : 'Gỡ ảnh đại diện tài nguyên',
    });

    return fetchResourceDetailOnClient(client, existing.id);
  });
}

export async function listResourceEvents(
  pool: Pool,
  id: string,
): Promise<ResourceEventDto[]> {
  if (!isUuid(id)) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }
  const existsRes = await pool.query<{ id: string }>(
    'SELECT id FROM tourism_resources WHERE id = $1',
    [id],
  );
  if (!existsRes.rows[0]) {
    throw new SurveyHttpError(404, 'Không tìm thấy tài nguyên du lịch.');
  }

  const res = await pool.query<ResourceEventRow>(
    `SELECT id, resource_id, action, actor, request_id, before, after, note, created_at
       FROM tourism_resource_events
      WHERE resource_id = $1
      ORDER BY created_at DESC, id DESC`,
    [id],
  );

  return res.rows.map((row) => ({
    id: row.id,
    resourceId: row.resource_id,
    action: row.action,
    actor: row.actor,
    actorLabel: ADMIN_ACTOR_LABEL,
    requestId: row.request_id,
    before: row.before,
    after: row.after,
    note: row.note,
    createdAt: row.created_at.toISOString(),
  }));
}

export async function findDuplicates(
  pool: Pool,
  params: {
    name?: string;
    village?: string;
    lat?: string;
    lng?: string;
    excludeId?: string;
    allowedVillageIds?: string[];
  },
): Promise<{ items: DuplicateWarningDto[] }> {
  let villageId: string | null = null;
  if (params.village !== undefined && params.village !== '') {
    const resolved = await resolveVillageFilter(pool, params.village);
    villageId = resolved?.id ?? null;
  }

  if (params.allowedVillageIds !== undefined) {
    if (params.allowedVillageIds.length === 0) {
      return { items: [] };
    }
    if (villageId && !params.allowedVillageIds.includes(villageId)) {
      return { items: [] };
    }
  }

  let excludeId: string | null = null;
  if (params.excludeId !== undefined && params.excludeId !== '') {
    if (!isUuid(params.excludeId)) {
      throw new SurveyHttpError(400, 'Tham số excludeId không hợp lệ.');
    }
    excludeId = params.excludeId;
  }

  const coords = parseCoordinatePair(params.lat, params.lng);
  let items = await findDuplicateResourcesOnClient(pool, {
    name: params.name ?? null,
    villageId,
    lat: coords.lat,
    lng: coords.lng,
    excludeId,
  });

  if (params.allowedVillageIds !== undefined) {
    const allowedSet = new Set(params.allowedVillageIds);
    items = items.filter((item) => allowedSet.has(item.villageId));
  }

  return { items };
}
