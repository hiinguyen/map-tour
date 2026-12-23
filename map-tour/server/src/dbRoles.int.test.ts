import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { INIT_DIR, MIGRATIONS_DIR, REPO_ROOT } from './test/pgHarness.js';

// Least-privilege database roles (ops/db-roles). Runs in its own database inside the integration cluster:
// init + migrations up to 024 (the production level), then 10_apply.sql, then migration 025 applied by
// map_tour_migrator, then 90_rollback.sql. Superuser is only used to set up and to apply the role SQL.

const ROLES_DIR = path.join(REPO_ROOT, 'ops', 'db-roles');
const CHATBOT_TABLES = [
  'villages', 'sites', 'heritage_buildings', 'heritage_building_technical_details', 'intangible_heritage_items',
  'craft_products', 'decorative_art_items', 'history_stories', 'media',
];
const SENSITIVE_TABLES = [
  'users', 'user_roles', 'user_mfa_factors', 'user_mfa_recovery_codes', 'auth_sessions', 'auth_mfa_challenges',
  'iam_audit_events', 'admin_grants', 'craft_products_internal', 'survey_records', 'tourism_resources', 'schema_migrations',
];
const NEW_ROLES = ['map_tour_owner', 'map_tour_migrator', 'map_tour_api', 'map_tour_chatbot_ro'];

const readSql = async (dir: string, file: string) =>
  (await fs.readFile(path.join(dir, file), 'utf8')).replace(/^\\set .*$/gm, '');

async function denied(client: Client, sql: string): Promise<string> {
  try {
    await client.query(sql);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return 'ALLOWED';
}

describe('ops/db-roles least-privilege model', () => {
  const env = inject('pgTestEnv');
  const database = `lp_${crypto.randomBytes(5).toString('hex')}`;
  const passwords: Record<string, string> = {};
  let admin: Client;

  const connectAs = async (user: string, db = database) => {
    const client = new Client({
      host: env.POSTGRES_HOST, port: Number(env.POSTGRES_PORT), database: db,
      user, password: user === env.POSTGRES_USER ? env.POSTGRES_PASSWORD : passwords[user],
    });
    await client.connect();
    return client;
  };

  beforeAll(async () => {
    const bootstrap = await connectAs(env.POSTGRES_USER, env.POSTGRES_DB);
    await bootstrap.query(`CREATE DATABASE ${database}`);
    await bootstrap.end();
    admin = await connectAs(env.POSTGRES_USER);
    for (const file of (await fs.readdir(INIT_DIR)).filter((f) => /^\d+.*\.sql$/.test(f)).sort()) {
      await admin.query(await readSql(INIT_DIR, file));
    }
    const migrations = (await fs.readdir(MIGRATIONS_DIR)).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort();
    for (const file of migrations.filter((f) => f < '025')) {
      await admin.query(await readSql(MIGRATIONS_DIR, file));
      await admin.query('INSERT INTO schema_migrations (filename) VALUES ($1) ON CONFLICT DO NOTHING', [file]);
    }
  }, 180_000);

  afterAll(async () => {
    await admin.query(await readSql(ROLES_DIR, '90_rollback.sql')).catch(() => undefined);
    await admin.end();
    const bootstrap = await connectAs(env.POSTGRES_USER, env.POSTGRES_DB);
    await bootstrap.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`);
    await bootstrap.end();
  });

  it('applies idempotently at migration level 024 and passes 20_verify.sql', async () => {
    const ledger = await admin.query<{ max: string }>('SELECT max(filename) FROM schema_migrations');
    expect(ledger.rows[0].max).toMatch(/^024_/);
    const apply = await readSql(ROLES_DIR, '10_apply.sql');
    await admin.query(apply);
    await admin.query(apply);
    await admin.query(await readSql(ROLES_DIR, '20_verify.sql'));
    const roles = await admin.query(
      `SELECT rolname, rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls FROM pg_roles WHERE rolname = ANY($1)`,
      [NEW_ROLES],
    );
    expect(roles.rowCount).toBe(4);
    for (const role of roles.rows) {
      expect(role.rolsuper || role.rolcreaterole || role.rolcreatedb || role.rolbypassrls).toBe(false);
      expect(role.rolcanlogin).toBe(role.rolname !== 'map_tour_owner');
    }
    for (const role of ['map_tour_api', 'map_tour_chatbot_ro', 'map_tour_migrator']) {
      passwords[role] = crypto.randomBytes(18).toString('hex');
      await admin.query(`ALTER ROLE ${role} PASSWORD '${passwords[role]}'`);
    }
  });

  it('chatbot reads only the 9 content tables and cannot write', async () => {
    const bot = await connectAs('map_tour_chatbot_ro');
    try {
      for (const table of CHATBOT_TABLES) {
        await expect(bot.query(`SELECT * FROM ${table} LIMIT 1`)).resolves.toBeDefined();
      }
      for (const table of SENSITIVE_TABLES) {
        expect(await denied(bot, `SELECT 1 FROM ${table} LIMIT 1`)).toMatch(/permission denied/);
      }
      expect(await denied(bot, 'UPDATE villages SET name = name WHERE false')).toMatch(/read-only transaction/);
      expect(await denied(bot, 'BEGIN READ WRITE; UPDATE villages SET name = name WHERE false')).toMatch(/permission denied/);
      await bot.query('ROLLBACK');
      expect(await denied(bot, 'BEGIN READ WRITE; CREATE TABLE x_bot (i int)')).toMatch(/permission denied/);
      await bot.query('ROLLBACK');
    } finally {
      await bot.end();
    }
  });

  it('api has DML but no DDL, TRUNCATE, audit tampering, ledger writes or superuser paths', async () => {
    const api = await connectAs('map_tour_api');
    try {
      await expect(api.query('SELECT id FROM users LIMIT 1')).resolves.toBeDefined();
      await expect(api.query(`SELECT nextval('tourism_resource_code_seq')`)).resolves.toBeDefined();
      await api.query('BEGIN');
      await expect(api.query(`INSERT INTO iam_audit_events (actor_kind, action, outcome) VALUES ('system', 'lp.test', 'success')`)).resolves.toBeDefined();
      await api.query('ROLLBACK');
      const denials: Record<string, RegExp> = {
        'CREATE TABLE x_api (i int)': /permission denied for schema public/,
        'ALTER TABLE villages ADD COLUMN x int': /must be owner/,
        'DROP TABLE media': /must be owner/,
        'TRUNCATE villages': /permission denied/,
        'UPDATE iam_audit_events SET action = action WHERE false': /permission denied/,
        'DELETE FROM iam_audit_events WHERE false': /permission denied/,
        "INSERT INTO schema_migrations (filename) VALUES ('x')": /permission denied/,
        'SELECT rolpassword FROM pg_authid LIMIT 1': /permission denied/,
        'CREATE ROLE evil': /permission denied/,
        "COPY (SELECT 1) TO PROGRAM 'id'": /permission denied|must be superuser/,
        'SET ROLE map_tour_owner': /permission denied/,
      };
      for (const [sql, pattern] of Object.entries(denials)) {
        expect(await denied(api, sql), sql).toMatch(pattern);
      }
    } finally {
      await api.end();
    }
  });

  it('migrator applies migration 025 as map_tour_owner; api inherits DML, chatbot gets nothing', async () => {
    const tablesSql = `SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                        WHERE n.nspname = 'public' AND c.relkind = 'r'`;
    const before = new Set((await admin.query<{ relname: string }>(tablesSql)).rows.map((r) => r.relname));
    const migrator = await connectAs('map_tour_migrator');
    try {
      expect((await migrator.query('SELECT current_user')).rows[0].current_user).toBe('map_tour_owner');
      expect(await denied(migrator, 'CREATE ROLE evil2')).toMatch(/permission denied/);
      expect(await denied(migrator, 'SELECT rolpassword FROM pg_authid LIMIT 1')).toMatch(/permission denied/);
      const file = (await fs.readdir(MIGRATIONS_DIR)).find((f) => f.startsWith('025_'));
      expect(file).toBeDefined();
      await migrator.query(await readSql(MIGRATIONS_DIR, file!));
      await migrator.query('INSERT INTO schema_migrations (filename) VALUES ($1)', [file]);
    } finally {
      await migrator.end();
    }
    const created = await admin.query(
      `SELECT c.relname, pg_get_userbyid(c.relowner) AS owner,
              has_table_privilege('map_tour_api', c.oid, 'SELECT,INSERT,UPDATE,DELETE') AS api_dml,
              has_table_privilege('map_tour_chatbot_ro', c.oid, 'SELECT') AS bot_select
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind = 'r' AND NOT (c.relname = ANY($1))`,
      [[...before]],
    );
    expect(created.rowCount).toBeGreaterThanOrEqual(6);
    for (const row of created.rows) {
      expect(row.owner, row.relname).toBe('map_tour_owner');
      expect(row.api_dml, row.relname).toBe(true);
      expect(row.bot_select, row.relname).toBe(false);
    }
    await admin.query(await readSql(ROLES_DIR, '20_verify.sql'));
  });

  it('rolls back cleanly and re-applies', async () => {
    await admin.query(await readSql(ROLES_DIR, '90_rollback.sql'));
    const left = await admin.query('SELECT count(*)::int AS n FROM pg_roles WHERE rolname = ANY($1)', [NEW_ROLES]);
    expect(left.rows[0].n).toBe(0);
    const foreign = await admin.query(
      `SELECT count(*)::int AS n FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r','S') AND c.relowner <> (SELECT oid FROM pg_roles WHERE rolname = current_user)`,
    );
    expect(foreign.rows[0].n).toBe(0);
    await admin.query(await readSql(ROLES_DIR, '10_apply.sql'));
    await admin.query(await readSql(ROLES_DIR, '20_verify.sql'));
  });
});
