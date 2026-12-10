import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { PoolClient } from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { pool } from './db.js';
import { MIGRATIONS_DIR } from './test/pgHarness.js';

const MIGRATION_018_PATH = path.join(MIGRATIONS_DIR, '018_tourism_resource_categories.sql');

const PRE_EXISTING_TABLES = [
  'villages',
  'sites',
  'heritage_buildings',
  'heritage_building_technical_details',
  'history_stories',
  'decorative_art_items',
  'intangible_heritage_items',
  'craft_products',
  'craft_products_internal',
  'media',
] as const;

const EXPECTED_TREE: ReadonlyArray<{
  code: string;
  parent_code: string | null;
  level: number;
  name: string;
  examples: string | null;
  sort_order: number;
  is_leaf: boolean;
}> = [
  { code: '1', parent_code: null, level: 1, name: 'Tài nguyên du lịch văn hóa', examples: null, sort_order: 1, is_leaf: false },
  { code: '1.1', parent_code: '1', level: 2, name: 'Văn hóa vật thể', examples: null, sort_order: 1, is_leaf: false },
  { code: '1.1.1', parent_code: '1.1', level: 3, name: 'Di sản kiến trúc, không gian và sản xuất', examples: null, sort_order: 1, is_leaf: false },
  { code: '1.1.1.1', parent_code: '1.1.1', level: 4, name: 'Công trình tôn giáo tín ngưỡng', examples: 'đình, chùa, đền, miếu, văn chỉ, nhà thờ họ…', sort_order: 1, is_leaf: true },
  { code: '1.1.1.2', parent_code: '1.1.1', level: 4, name: 'Công trình nhà ở truyền thống / nhà cổ', examples: null, sort_order: 2, is_leaf: true },
  { code: '1.1.1.3', parent_code: '1.1.1', level: 4, name: 'Công trình sinh hoạt cộng đồng', examples: 'cổng làng, giếng cổ, cầu đá, điếm canh, chợ làng…', sort_order: 3, is_leaf: true },
  { code: '1.1.1.4', parent_code: '1.1.1', level: 4, name: 'Công trình, không gian sản xuất nghề truyền thống', examples: 'lò gạch, lò gốm, xưởng thủ công, sân phơi…', sort_order: 4, is_leaf: true },
  { code: '1.1.1.5', parent_code: '1.1.1', level: 4, name: 'Tổ hợp cảnh quan văn hóa – kiến trúc truyền thống', examples: 'cụm cây đa – bến nước – sân đình, cổng làng – cây cổ thụ, tuyến đường làng ngõ xóm…', sort_order: 5, is_leaf: true },
  { code: '1.1.2', parent_code: '1.1', level: 3, name: 'Di vật, cổ vật và nghệ thuật tạo hình – trang trí', examples: null, sort_order: 2, is_leaf: false },
  { code: '1.1.2.1', parent_code: '1.1.2', level: 4, name: 'Hội họa truyền thống', examples: 'tranh dân gian, tranh thờ, tranh tường hoặc các hình vẽ màu khác', sort_order: 1, is_leaf: true },
  { code: '1.1.2.2', parent_code: '1.1.2', level: 4, name: 'Chạm khắc và trang trí kiến trúc', examples: 'trang trí gắn với mái nhà, chạm khắc trực tiếp trên cấu kiện kiến trúc, trang trí rời gắn với cấu kiện kiến trúc', sort_order: 2, is_leaf: true },
  { code: '1.1.2.3', parent_code: '1.1.2', level: 4, name: 'Điêu khắc', examples: 'tượng thờ, tượng không thờ cúng, phù điêu', sort_order: 3, is_leaf: true },
  { code: '1.1.2.4', parent_code: '1.1.2', level: 4, name: 'Đồ thờ và đồ nghi lễ', examples: 'án thờ, sập thờ, khám thờ, đồ tự khí, đồ tế khí, đồ nghi trượng', sort_order: 4, is_leaf: true },
  { code: '1.1.2.5', parent_code: '1.1.2', level: 4, name: 'Nhạc cụ nghi lễ', examples: 'chuông, trống, khánh, mõ', sort_order: 5, is_leaf: true },
  { code: '1.1.2.6', parent_code: '1.1.2', level: 4, name: 'Văn bia và tư liệu Hán Nôm', examples: 'bia chữ, bia phù điêu, bia ma nhai, sắc phong, gia phả…', sort_order: 6, is_leaf: true },
  { code: '1.2', parent_code: '1', level: 2, name: 'Văn hóa phi vật thể', examples: null, sort_order: 2, is_leaf: false },
  { code: '1.2.1', parent_code: '1.2', level: 3, name: 'Lễ hội, tín ngưỡng và tập quán xã hội', examples: null, sort_order: 1, is_leaf: false },
  { code: '1.2.1.1', parent_code: '1.2.1', level: 4, name: 'Lễ hội', examples: 'lễ hội làng, lễ hội nghề, lễ hội theo mùa hoặc tưởng niệm nhân vật, sự kiện; nghi thức, hoạt động và không gian thực hành gắn với lễ hội', sort_order: 1, is_leaf: true },
  { code: '1.2.1.2', parent_code: '1.2.1', level: 4, name: 'Tín ngưỡng thờ Mẫu', examples: null, sort_order: 2, is_leaf: true },
  { code: '1.2.1.3', parent_code: '1.2.1', level: 4, name: 'Tín ngưỡng phồn thực', examples: null, sort_order: 3, is_leaf: true },
  { code: '1.2.1.4', parent_code: '1.2.1', level: 4, name: 'Tín ngưỡng thờ thành hoàng và thờ tổ nghề', examples: null, sort_order: 4, is_leaf: true },
  { code: '1.2.1.5', parent_code: '1.2.1', level: 4, name: 'Tín ngưỡng, tập quán xã hội khác', examples: 'hương ước, lệ làng, phong tục…', sort_order: 5, is_leaf: true },
  { code: '1.2.1.6', parent_code: '1.2.1', level: 4, name: 'Tập quán xã hội, hương ước, lệ làng, phong tục, nghi lễ cộng đồng và trò chơi dân gian', examples: null, sort_order: 6, is_leaf: true },
  { code: '1.2.2', parent_code: '1.2', level: 3, name: 'Nghệ thuật trình diễn dân gian', examples: null, sort_order: 2, is_leaf: false },
  { code: '1.2.2.1', parent_code: '1.2.2', level: 4, name: 'Chèo', examples: null, sort_order: 1, is_leaf: true },
  { code: '1.2.2.2', parent_code: '1.2.2', level: 4, name: 'Múa rối nước', examples: null, sort_order: 2, is_leaf: true },
  { code: '1.2.2.3', parent_code: '1.2.2', level: 4, name: 'Quan họ', examples: null, sort_order: 3, is_leaf: true },
  { code: '1.2.2.4', parent_code: '1.2.2', level: 4, name: 'Ca trù', examples: null, sort_order: 4, is_leaf: true },
  { code: '1.2.2.5', parent_code: '1.2.2', level: 4, name: 'Xẩm', examples: null, sort_order: 5, is_leaf: true },
  { code: '1.2.2.6', parent_code: '1.2.2', level: 4, name: 'Nghệ thuật trình diễn khác', examples: 'chầu văn, hát trống quân, hát ví…', sort_order: 6, is_leaf: true },
  { code: '1.2.3', parent_code: '1.2', level: 3, name: 'Nghề thủ công truyền thống', examples: null, sort_order: 3, is_leaf: false },
  { code: '1.2.3.1', parent_code: '1.2.3', level: 4, name: 'Tri thức và kỹ năng nghề', examples: 'tri thức, kỹ năng, bí quyết chế tác, quy trình thực hành nghề, công cụ nghề, nghệ nhân và hình thức truyền dạy', sort_order: 1, is_leaf: true },
  { code: '1.2.3.2', parent_code: '1.2.3', level: 4, name: 'Sản phẩm thủ công mỹ nghệ, sản phẩm nghề đặc trưng', examples: 'thể hiện kỹ thuật, tri thức, thẩm mỹ và bản sắc của nghề tại địa phương', sort_order: 2, is_leaf: true },
  { code: '1.2.4', parent_code: '1.2', level: 3, name: 'Ẩm thực và tri thức dân gian', examples: null, sort_order: 4, is_leaf: false },
  { code: '1.2.4.1', parent_code: '1.2.4', level: 4, name: 'Ẩm thực truyền thống', examples: 'món ăn, thức uống, nguyên liệu, cách chế biến, bảo quản và tập quán ẩm thực truyền thống của địa phương', sort_order: 1, is_leaf: true },
  { code: '1.2.4.2', parent_code: '1.2.4', level: 4, name: 'Tri thức chữa bệnh bằng lá thuốc / y dược cổ truyền', examples: null, sort_order: 2, is_leaf: true },
  { code: '1.2.4.3', parent_code: '1.2.4', level: 4, name: 'Tri thức may đo trang phục truyền thống', examples: null, sort_order: 3, is_leaf: true },
  { code: '1.2.4.4', parent_code: '1.2.4', level: 4, name: 'Tri thức dân gian khác', examples: 'canh tác nông nghiệp, thủy lợi, xây dựng truyền thống', sort_order: 4, is_leaf: true },
  { code: '1.2.5', parent_code: '1.2', level: 3, name: 'Tiếng nói, chữ viết và ngữ văn dân gian', examples: null, sort_order: 5, is_leaf: false },
  { code: '1.2.5.1', parent_code: '1.2.5', level: 4, name: 'Ngữ văn dân gian', examples: 'truyền thuyết, ca dao, tục ngữ, câu đố, giai thoại, truyện kể về làng và các hình thức ngữ văn dân gian khác…', sort_order: 1, is_leaf: true },
  { code: '1.2.6', parent_code: '1.2', level: 3, name: 'Các giá trị văn hóa khác', examples: null, sort_order: 6, is_leaf: false },
  { code: '1.2.6.1', parent_code: '1.2.6', level: 4, name: 'Sự kiện, nhân vật, danh nhân, tổ nghề và ký ức lịch sử – văn hóa của cộng đồng', examples: 'anh hùng dân tộc, tổ nghề, danh nhân khoa bảng…', sort_order: 1, is_leaf: true },
  { code: '2', parent_code: null, level: 1, name: 'Tài nguyên du lịch tự nhiên', examples: null, sort_order: 2, is_leaf: false },
  { code: '2.1', parent_code: '2', level: 2, name: 'Cảnh quan thiên nhiên', examples: 'cánh đồng lúa, đầm sen, vùng trồng hoa / cây cảnh, vườn cây ăn quả và các không gian tự nhiên đặc trưng khác của làng…', sort_order: 1, is_leaf: true },
  { code: '2.2', parent_code: '2', level: 2, name: 'Các yếu tố địa chất, địa mạo', examples: 'núi, đồi, gò, hang động, bãi bồi ven sông…', sort_order: 2, is_leaf: true },
  { code: '2.3', parent_code: '2', level: 2, name: 'Khí hậu, thủy văn, hệ sinh thái', examples: null, sort_order: 3, is_leaf: false },
  { code: '2.3.1', parent_code: '2.3', level: 3, name: 'Hệ thống sông, hồ tự nhiên, đầm phá, vùng đất ngập nước', examples: null, sort_order: 1, is_leaf: true },
  { code: '2.3.2', parent_code: '2.3', level: 3, name: 'Hệ sinh thái và đa dạng sinh học bản địa', examples: 'nơi cư trú hoặc sinh sản của các loài động, thực vật tiêu biểu (khu vực chim làm tổ, vườn cò, rừng ngập mặn ven biển…)', sort_order: 2, is_leaf: true },
  { code: '2.3.3', parent_code: '2.3', level: 3, name: 'Cây di sản, cây cổ thụ có giá trị tự nhiên, cảnh quan', examples: null, sort_order: 3, is_leaf: true },
];

// Exact rollback SQL documented in docs/module-4.1/HANDOVER.md §5
const ROLLBACK_018_SQL = `
BEGIN;
DROP TABLE IF EXISTS survey_record_categories;
DELETE FROM survey_record_events WHERE action = 'categorized';
ALTER TABLE survey_record_events DROP CONSTRAINT IF EXISTS chk_survey_record_events_action;
ALTER TABLE survey_record_events ADD CONSTRAINT chk_survey_record_events_action CHECK (
  action IN (
    'created',
    'saved',
    'submitted',
    'admin_edited',
    'returned',
    'approved',
    'rejected',
    'media_added',
    'media_removed'
  )
);
DROP TABLE IF EXISTS tourism_resource_categories;
DELETE FROM schema_migrations WHERE filename = '018_tourism_resource_categories.sql';
COMMIT;
`;

async function withRollback<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    return await fn(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

async function expectPgErrorCode(
  client: PoolClient,
  sql: string,
  params: unknown[],
  expectedCode: string,
): Promise<void> {
  await client.query('SAVEPOINT sp_expect_err');
  let caught: unknown;
  try {
    await client.query(sql, params);
  } catch (error) {
    caught = error;
  } finally {
    await client.query('ROLLBACK TO SAVEPOINT sp_expect_err');
    await client.query('RELEASE SAVEPOINT sp_expect_err');
  }
  expect(caught, `Expected PostgreSQL error ${expectedCode}, but query succeeded`).toBeDefined();
  expect((caught as { code?: string }).code).toBe(expectedCode);
}

async function getSeededVillageId(): Promise<string> {
  const res = await pool.query<{ id: string }>('SELECT id FROM villages ORDER BY created_at ASC LIMIT 1');
  expect(res.rows.length).toBeGreaterThan(0);
  return res.rows[0].id;
}

async function getTableRowCounts(): Promise<Record<string, number>> {
  const counts: Record<string, number> = {};
  for (const table of PRE_EXISTING_TABLES) {
    const res = await pool.query<{ count: string }>(`SELECT count(*)::text AS count FROM ${table}`);
    counts[table] = Number.parseInt(res.rows[0].count, 10);
  }
  return counts;
}

async function getConstraintsForTables(
  tables: string[],
): Promise<Array<{ table: string; name: string; def: string }>> {
  const res = await pool.query<{ table: string; name: string; def: string }>(
    `SELECT t.relname AS table, c.conname AS name, pg_get_constraintdef(c.oid) AS def
       FROM pg_constraint c
       JOIN pg_class t ON t.oid = c.conrelid
       JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = 'public' AND t.relname = ANY($1::text[])
      ORDER BY t.relname, c.conname`,
    [tables],
  );
  return res.rows;
}

function stripSqlCommentsAndStrings(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/'(?:''|[^'])*'/g, "''");
}

function compareCodesNumeric(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] ?? -1;
    const vb = pb[i] ?? -1;
    if (va !== vb) return va - vb;
  }
  return 0;
}

describe('Migration 018: tourism resource categories (CR-02, expand-only)', () => {
  afterAll(async () => {
    await pool.end();
  });

  it('seeds exactly 49 rows / 36 leaves (31 cultural, 5 natural) matching the full CR-02 tree verbatim', async () => {
    const ledger = await pool.query<{ filename: string }>(
      `SELECT filename FROM schema_migrations WHERE filename = '018_tourism_resource_categories.sql'`,
    );
    expect(ledger.rowCount).toBe(1);

    const res = await pool.query<{
      code: string;
      parent_code: string | null;
      level: number;
      name: string;
      examples: string | null;
      sort_order: number;
      is_leaf: boolean;
    }>(
      `SELECT code, parent_code, level, name, examples, sort_order, is_leaf
         FROM tourism_resource_categories`,
    );

    const rows = [...res.rows].sort((a, b) => compareCodesNumeric(a.code, b.code));
    expect(rows).toHaveLength(49);

    const leaves = rows.filter((r) => r.is_leaf);
    expect(leaves).toHaveLength(36);
    expect(leaves.filter((r) => r.code.startsWith('1.'))).toHaveLength(31);
    expect(leaves.filter((r) => r.code.startsWith('2.'))).toHaveLength(5);

    expect(rows).toEqual(EXPECTED_TREE);
  });

  it('enforces leaf-only FK, single primary per record, unique (record, code), CHECK constraints, CASCADE, and categorized event while keeping 017 rows valid', async () => {
    const villageId = await getSeededVillageId();

    await withRollback(async (client) => {
      // Old 017-style admin and public records remain valid
      const legacyAdmin = await client.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
         VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ 017 cũ', 'submitted', now())
         RETURNING id`,
        [villageId],
      );
      const recordId = legacyAdmin.rows[0].id;

      const publicHash = crypto.createHash('sha256').update(crypto.randomBytes(32)).digest('hex');
      const publicRec = await client.query<{ id: string }>(
        `INSERT INTO survey_records (
           form_key, form_version, village_id, title, source, status, submitted_at,
           contributor_name, consent_at, access_token_hash
         )
         VALUES ('canh_quan', '4.1.4-v1', $1, 'Hồ sơ công khai 017', 'public', 'submitted', now(), 'Nguyễn Văn A', now(), $2)
         RETURNING id`,
        [villageId, publicHash],
      );
      expect(publicRec.rows[0].id).toBeTruthy();

      // Valid leaf primary + secondary assignment
      await client.query(
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.1', 'primary'), ($1, '1.1.1.5', 'secondary'), ($1, '2.1', 'secondary')`,
        [recordId],
      );

      // Non-leaf assignment rejected by composite FK (23503)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1', 'secondary')`,
        [recordId],
        '23503',
      );

      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '2.3', 'secondary')`,
        [recordId],
        '23503',
      );

      // Explicit category_is_leaf = false rejected by CHECK (23514)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, category_is_leaf, role)
         VALUES ($1, '1.1.1', false, 'secondary')`,
        [recordId],
        '23514',
      );

      // Unknown category code rejected by FK (23503)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '9.9.9', 'secondary')`,
        [recordId],
        '23503',
      );

      // Second primary for the same record rejected by partial unique index (23505)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.2', 'primary')`,
        [recordId],
        '23505',
      );

      // Duplicate (record_id, category_code) rejected by PK (23505)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.1', 'secondary')`,
        [recordId],
        '23505',
      );

      // Invalid role rejected by CHECK (23514)
      await expectPgErrorCode(
        client,
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.3', 'other')`,
        [recordId],
        '23514',
      );

      // Catalogue table CHECK constraints
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('0.1', '1', 2, 'Sai mã', 99, true)`,
        [],
        '23514',
      );
      // Migration 019 relaxed level from `1..4 AND level = segments` to `level BETWEEN 1 AND 6`
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3.1', '1', 7, 'Sai cấp', 99, true)`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3', '1', 1, 'Gốc có cha', 99, true)`,
        [],
        '23514',
      );
      await expectPgErrorCode(
        client,
        `INSERT INTO tourism_resource_categories (code, parent_code, level, name, sort_order, is_leaf)
         VALUES ('3', NULL, 1, '   ', 99, true)`,
        [],
        '23514',
      );

      // All 017 event actions AND new 'categorized' action accepted
      const allActions = [
        'created',
        'saved',
        'submitted',
        'admin_edited',
        'returned',
        'approved',
        'rejected',
        'media_added',
        'media_removed',
        'categorized',
      ];
      for (const action of allActions) {
        const snap =
          action === 'categorized'
            ? JSON.stringify({ primary: '1.1.1.1', secondary: ['1.1.1.5', '2.1'] })
            : action === 'submitted'
              ? JSON.stringify({ title: 'T', answers: {}, restricted_answers: {} })
              : null;
        await client.query(
          `INSERT INTO survey_record_events (record_id, action, actor, note, snapshot)
           VALUES ($1, $2, 'admin', 'test', $3::jsonb)`,
          [recordId, action, snap],
        );
      }

      // ON DELETE CASCADE cleans up survey_record_categories
      await client.query('DELETE FROM survey_records WHERE id = $1', [recordId]);
      const left = await client.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM survey_record_categories WHERE record_id = $1',
        [recordId],
      );
      expect(left.rows[0].count).toBe('0');
    });
  });

  it('is idempotent and expand-only: re-running 018 changes no row counts or constraints and SQL has no destructive statements', async () => {
    const sql = await fs.readFile(MIGRATION_018_PATH, 'utf-8');

    const strippedSql = stripSqlCommentsAndStrings(sql);
    const statements = strippedSql
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);

    for (const stmt of statements) {
      expect(stmt).not.toMatch(/^(?:DELETE|TRUNCATE|UPDATE)\b/i);
      expect(stmt).not.toMatch(/\bDELETE\s+FROM\b/i);
      expect(stmt).not.toMatch(/\bTRUNCATE\b/i);
      expect(stmt).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(stmt).not.toMatch(/\bDROP\s+COLUMN\b/i);
    }

    const countsBefore = await getTableRowCounts();
    const constraintsBefore = await getConstraintsForTables([
      'media',
      'survey_records',
      'survey_record_events',
      'tourism_resource_categories',
      'survey_record_categories',
    ]);
    const catCountBefore = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM tourism_resource_categories',
    );

    // Re-execute 018_tourism_resource_categories.sql a second time on the same DB
    await pool.query(sql);

    const countsAfter = await getTableRowCounts();
    const constraintsAfter = await getConstraintsForTables([
      'media',
      'survey_records',
      'survey_record_events',
      'tourism_resource_categories',
      'survey_record_categories',
    ]);
    const catCountAfter = await pool.query<{ count: string }>(
      'SELECT count(*)::text AS count FROM tourism_resource_categories',
    );

    expect(countsAfter).toEqual(countsBefore);
    expect(constraintsAfter).toEqual(constraintsBefore);
    expect(catCountAfter.rows[0].count).toBe(catCountBefore.rows[0].count);
    expect(catCountAfter.rows[0].count).toBe('49');

    const indexesRes = await pool.query<{ indexname: string }>(
      `SELECT indexname
         FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('tourism_resource_categories', 'survey_record_categories')`,
    );
    const indexNames = indexesRes.rows.map((r) => r.indexname);
    expect(indexNames).toContain('idx_survey_record_categories_primary_unique');
    expect(indexNames).toContain('idx_survey_record_categories_category_code');
  });

  it('supports documented rollback SQL and cleanly re-applies migration 018', async () => {
    const migration018Sql = await fs.readFile(MIGRATION_018_PATH, 'utf-8');
    const migration019Path = path.join(MIGRATIONS_DIR, '019_resource_category_management.sql');
    const has019 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '019_resource_category_management.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration019Sql = has019 ? await fs.readFile(migration019Path, 'utf-8') : null;
    const migration020Path = path.join(MIGRATIONS_DIR, '020_tourism_resources.sql');
    const has020 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '020_tourism_resources.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration020Sql = has020 ? await fs.readFile(migration020Path, 'utf-8') : null;
    const migration021Path = path.join(MIGRATIONS_DIR, '021_resource_imports.sql');
    const has021 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '021_resource_imports.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration021Sql = has021 ? await fs.readFile(migration021Path, 'utf-8') : null;
    const migration025Path = path.join(MIGRATIONS_DIR, '025_heritage_work_media.sql');
    const has025 = await pool
      .query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '025_heritage_work_media.sql'`,
      )
      .then((r) => (r.rowCount ?? 0) > 0);
    const migration025Sql = has025 ? await fs.readFile(migration025Path, 'utf-8') : null;
    const villageId = await getSeededVillageId();

    // Seed a temporary record + category + categorized event so rollback deletes them cleanly
    const tempRec = await pool.query<{ id: string }>(
      `INSERT INTO survey_records (form_key, form_version, village_id, title, status, submitted_at)
       VALUES ('kien_truc', '4.1.1-v1', $1, 'Hồ sơ kiểm thử rollback 018', 'submitted', now())
       RETURNING id`,
      [villageId],
    );
    const tempRecId = tempRec.rows[0].id;

    try {
      await pool.query(
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.1', 'primary')`,
        [tempRecId],
      );
      await pool.query(
        `INSERT INTO survey_record_events (record_id, action, actor, note, snapshot)
         VALUES ($1, 'categorized', 'admin', 'Chính: 1.1.1.1', '{"primary":"1.1.1.1","secondary":[]}'::jsonb)`,
        [tempRecId],
      );

      // If migration 025 is applied (depends on tourism_resources), drop 025 first
      if (has025) {
        await pool.query(`
          BEGIN;
          DROP TABLE IF EXISTS work_search_documents;
          DROP TABLE IF EXISTS work_revision_events;
          ALTER TABLE IF EXISTS heritage_works DROP CONSTRAINT IF EXISTS fk_heritage_works_published_revision;
          DROP TABLE IF EXISTS work_revisions;
          DROP TABLE IF EXISTS work_geo_features;
          DROP TABLE IF EXISTS work_media_links;
          DROP TABLE IF EXISTS work_narratives;
          DROP TABLE IF EXISTS media_derivatives;
          DROP TABLE IF EXISTS media_asset_versions;
          DROP TABLE IF EXISTS media_assets;
          DROP TABLE IF EXISTS work_sections;
          DROP TABLE IF EXISTS source_references;
          DROP TABLE IF EXISTS work_import_items;
          DROP TABLE IF EXISTS work_import_batches;
          DROP TABLE IF EXISTS heritage_works;
          DELETE FROM schema_migrations WHERE filename = '025_heritage_work_media.sql';
          COMMIT;
        `);
      }

      // If migration 021 is applied (dependent table resource_import_rows), drop 021 first
      if (has021) {
        await pool.query(`
          BEGIN;
          DROP INDEX IF EXISTS idx_tourism_resources_import_batch_id;
          ALTER TABLE tourism_resources DROP CONSTRAINT IF EXISTS fk_tourism_resources_import_batch;
          DROP TABLE IF EXISTS resource_import_rows;
          DROP TABLE IF EXISTS resource_import_batches;
          DELETE FROM schema_migrations WHERE filename = '021_resource_imports.sql';
          COMMIT;
        `);
      }

      // If migration 020 is applied (dependent table tourism_resource_category_assignments), drop 020 first
      if (has020) {
        await pool.query(`
          BEGIN;
          DROP TABLE IF EXISTS tourism_resource_events;
          DROP TABLE IF EXISTS tourism_resource_survey_links;
          DROP TABLE IF EXISTS tourism_resource_category_assignments;
          DROP TRIGGER IF EXISTS trg_tourism_resources_updated_at ON tourism_resources;
          DROP TABLE IF EXISTS tourism_resources;
          DROP SEQUENCE IF EXISTS tourism_resource_code_seq;
          DELETE FROM schema_migrations WHERE filename = '020_tourism_resources.sql';
          COMMIT;
        `);
      }

      // If migration 019 is applied (dependent table tourism_resource_category_events), drop 019 first
      if (has019) {
        await pool.query(`
          BEGIN;
          DROP TABLE IF EXISTS tourism_resource_category_events;
          DROP TRIGGER IF EXISTS trg_tourism_resource_categories_updated_at ON tourism_resource_categories;
          DELETE FROM schema_migrations WHERE filename = '019_resource_category_management.sql';
          COMMIT;
        `);
      }

      // Run documented rollback SQL
      await pool.query(ROLLBACK_018_SQL);

      // Verify tables & ledger row removed
      const tablesAfterRollback = await pool.query<{ tablename: string }>(
        `SELECT tablename
           FROM pg_tables
          WHERE schemaname = 'public'
            AND tablename IN ('tourism_resource_categories', 'survey_record_categories')`,
      );
      expect(tablesAfterRollback.rows).toHaveLength(0);

      const ledgerAfterRollback = await pool.query<{ filename: string }>(
        `SELECT filename FROM schema_migrations WHERE filename = '018_tourism_resource_categories.sql'`,
      );
      expect(ledgerAfterRollback.rowCount).toBe(0);

      // Verify 017 CHECK constraint restored: 'categorized' is now rejected
      await withRollback(async (client) => {
        await expectPgErrorCode(
          client,
          `INSERT INTO survey_record_events (record_id, action, actor)
           VALUES ($1, 'categorized', 'admin')`,
          [tempRecId],
          '23514',
        );
      });

      // Re-apply migration 018 and restore ledger entry
      await pool.query(migration018Sql);
      await pool.query(
        `INSERT INTO schema_migrations (filename) VALUES ('018_tourism_resource_categories.sql')
         ON CONFLICT (filename) DO NOTHING`,
      );

      if (migration019Sql) {
        await pool.query(migration019Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('019_resource_category_management.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }

      if (migration020Sql) {
        await pool.query(migration020Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('020_tourism_resources.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }

      if (migration021Sql) {
        await pool.query(migration021Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('021_resource_imports.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }

      if (migration025Sql) {
        await pool.query(migration025Sql);
        await pool.query(
          `INSERT INTO schema_migrations (filename) VALUES ('025_heritage_work_media.sql')
           ON CONFLICT (filename) DO NOTHING`,
        );
      }

      const reappliedCount = await pool.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM tourism_resource_categories',
      );
      expect(reappliedCount.rows[0].count).toBe('49');

      // Verify 'categorized' and category assignment work again after re-apply
      await pool.query(
        `INSERT INTO survey_record_categories (record_id, category_code, role)
         VALUES ($1, '1.1.1.1', 'primary')`,
        [tempRecId],
      );
      await pool.query(
        `INSERT INTO survey_record_events (record_id, action, actor, snapshot)
         VALUES ($1, 'categorized', 'admin', '{"primary":"1.1.1.1","secondary":[]}'::jsonb)`,
        [tempRecId],
      );
    } finally {
      await pool.query('DELETE FROM survey_records WHERE id = $1', [tempRecId]);
    }
  });
});
