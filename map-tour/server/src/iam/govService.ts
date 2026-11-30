import type { Pool } from 'pg';
import { normalizeNameKey } from '../lib/slugify.js';
import { isUuid } from '../survey/surveyStorage.js';
import { IamError } from './errors.js';
import type { Principal, TenantKind } from './principal.js';

const VN_DIACRITIC_FROM =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const VN_DIACRITIC_TO =
  'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

function sqlFold(expr: string): string {
  return `regexp_replace(btrim(translate(lower(${expr}), '${VN_DIACRITIC_FROM}', '${VN_DIACRITIC_TO}')), '\\s+', ' ', 'g')`;
}

function escapeLike(str: string): string {
  return str.replace(/[\\%_]/g, '\\$&');
}

export interface GovTenantDto {
  id: string;
  kind: TenantKind;
  name: string;
  village: {
    id: string;
    name: string;
    slug: string;
  };
  status: 'active';
  approvedAt: string | null;
  activeMemberCount: number;
}

interface GovTenantRow {
  id: string;
  kind: TenantKind;
  name: string;
  village_id: string;
  village_name: string;
  village_slug: string | null;
  status: 'active';
  decided_at: Date | null;
  active_member_count: number;
}

function toGovTenantDto(row: GovTenantRow): GovTenantDto {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    village: {
      id: row.village_id,
      name: row.village_name,
      slug: row.village_slug ?? '',
    },
    status: row.status,
    approvedAt: row.decided_at ? new Date(row.decided_at).toISOString() : null,
    activeMemberCount: row.active_member_count,
  };
}

export async function listGovTenants(
  pool: Pool,
  principal: Principal,
  filters: {
    villageId?: string;
    kind?: string;
    q?: string;
    page?: string;
    pageSize?: string;
  },
): Promise<{ items: GovTenantDto[]; total: number; page: number; pageSize: number }> {
  const jurisdictionIds = principal.govJurisdiction.map((v) => v.id);
  const jurisdictionSet = new Set(jurisdictionIds);

  const page = filters.page ? Number.parseInt(filters.page, 10) : 1;
  const pageSize = filters.pageSize ? Number.parseInt(filters.pageSize, 10) : 20;
  if (!Number.isInteger(page) || page < 1) {
    throw new IamError(400, 'invalid_parameter', 'Tham số page phải là số nguyên >= 1.');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new IamError(400, 'invalid_parameter', 'Tham số pageSize phải là số nguyên từ 1 đến 100.');
  }

  const clauses: string[] = [`t.status = 'active'`];
  const params: unknown[] = [];

  if (filters.villageId && filters.villageId.length > 0) {
    if (!isUuid(filters.villageId)) {
      throw new IamError(400, 'invalid_parameter', 'Tham số villageId phải là UUID hợp lệ.');
    }
    if (!jurisdictionSet.has(filters.villageId)) {
      throw new IamError(
        403,
        'out_of_scope',
        'Làng nghề được lọc nằm ngoài địa bàn quản lý được phân công.',
      );
    }
    params.push(filters.villageId);
    clauses.push(`t.village_id = $${params.length}`);
  } else {
    params.push(jurisdictionIds);
    clauses.push(`t.village_id = ANY($${params.length}::uuid[])`);
  }

  if (filters.kind && filters.kind.length > 0) {
    if (filters.kind !== 'merchant' && filters.kind !== 'tour_operator') {
      throw new IamError(400, 'invalid_parameter', 'Tham số kind phải là merchant hoặc tour_operator.');
    }
    params.push(filters.kind);
    clauses.push(`t.kind = $${params.length}`);
  }

  if (filters.q && filters.q.length > 0) {
    const folded = normalizeNameKey(filters.q);
    if (folded.length > 0) {
      params.push(`%${escapeLike(folded)}%`);
      clauses.push(`${sqlFold('t.name')} LIKE $${params.length} ESCAPE '\\'`);
    }
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;

  const countRes = await pool.query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
       FROM tenants t
       JOIN villages v ON v.id = t.village_id
       ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const offset = (page - 1) * pageSize;
  const rowsRes = await pool.query<GovTenantRow>(
    `SELECT t.id,
            t.kind,
            t.name,
            v.id AS village_id,
            v.name AS village_name,
            v.slug AS village_slug,
            t.status,
            t.decided_at,
            (SELECT COUNT(*)::int
               FROM tenant_memberships tm
              WHERE tm.tenant_id = t.id
                AND tm.status = 'active') AS active_member_count
       FROM tenants t
       JOIN villages v ON v.id = t.village_id
       ${whereSql}
      ORDER BY t.decided_at DESC NULLS LAST, t.name ASC, t.id ASC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, pageSize, offset],
  );

  return {
    items: rowsRes.rows.map(toGovTenantDto),
    total,
    page,
    pageSize,
  };
}

export async function getGovTenantById(
  pool: Pool,
  principal: Principal,
  tenantId: string,
): Promise<GovTenantDto> {
  if (!isUuid(tenantId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị kinh doanh hoặc lữ hành.');
  }

  const jurisdictionIds = principal.govJurisdiction.map((v) => v.id);

  const res = await pool.query<GovTenantRow>(
    `SELECT t.id,
            t.kind,
            t.name,
            v.id AS village_id,
            v.name AS village_name,
            v.slug AS village_slug,
            t.status,
            t.decided_at,
            (SELECT COUNT(*)::int
               FROM tenant_memberships tm
              WHERE tm.tenant_id = t.id
                AND tm.status = 'active') AS active_member_count
       FROM tenants t
       JOIN villages v ON v.id = t.village_id
      WHERE t.id = $1
        AND t.status = 'active'
        AND t.village_id = ANY($2::uuid[])`,
    [tenantId, jurisdictionIds],
  );

  if (res.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy đơn vị kinh doanh hoặc lữ hành.');
  }

  return toGovTenantDto(res.rows[0]);
}
