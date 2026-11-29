import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pool } from '../db.js';
import { env } from '../env.js';
import { startIamTestServer, type IamTestContext } from '../test/iamTestHelper.js';

async function waitForAuditRow(
  correlationId: string,
  action?: string,
): Promise<{
  actor_user_id: string | null;
  actor_kind: string;
  actor_label: string | null;
  action: string;
  target_type: string | null;
  target_id: string | null;
  outcome: string;
  http_method: string | null;
  route: string | null;
  status_code: number | null;
  correlation_id: string | null;
  detail: Record<string, unknown> | null;
}> {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const res = await pool.query<{
      actor_user_id: string | null;
      actor_kind: string;
      actor_label: string | null;
      action: string;
      target_type: string | null;
      target_id: string | null;
      outcome: string;
      http_method: string | null;
      route: string | null;
      status_code: number | null;
      correlation_id: string | null;
      detail: Record<string, unknown> | null;
    }>(
      action
        ? `SELECT actor_user_id, actor_kind, actor_label, action, target_type, target_id,
                  outcome, http_method, route, status_code, correlation_id, detail
             FROM iam_audit_events
            WHERE correlation_id = $1 AND action = $2
            ORDER BY id DESC LIMIT 1`
        : `SELECT actor_user_id, actor_kind, actor_label, action, target_type, target_id,
                  outcome, http_method, route, status_code, correlation_id, detail
             FROM iam_audit_events
            WHERE correlation_id = $1
            ORDER BY id DESC LIMIT 1`,
      action ? [correlationId, action] : [correlationId],
    );
    if (res.rows[0]) {
      return res.rows[0];
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Timed out waiting for audit event with correlation_id=${correlationId}`);
}

describe('AT-IAM-02: Privileged-action audit middleware & correlation_id/request_id propagation', () => {
  let ctx: IamTestContext;
  let villageId: string;
  let owner: { userId: string; email: string; token: string };
  let tourist: { userId: string; email: string; token: string };
  let resourceId: string;
  let surveyId: string;

  beforeAll(async () => {
    ctx = await startIamTestServer(pool);
    villageId = (
      await pool.query<{ id: string }>(`SELECT id FROM villages ORDER BY name ASC LIMIT 1`)
    ).rows[0].id;

    owner = await ctx.createUserWithToken({
      prefix: 'aud-owner',
      adminGrant: { profileCode: 'OWNER', scopeType: 'global' },
    });
    tourist = await ctx.createUserWithToken({
      prefix: 'aud-tourist',
      businessRole: 'ROLE_TOURIST',
    });

    resourceId = (
      await pool.query<{ id: string }>(
        `INSERT INTO tourism_resources (village_id, resource_group, name, name_key, status, source_type)
         VALUES ($1, 'kien_truc', 'Audit Target Resource', 'audit target resource', 'draft', 'manual')
         RETURNING id`,
        [villageId],
      )
    ).rows[0].id;

    surveyId = (
      await pool.query<{ id: string }>(
        `INSERT INTO survey_records (form_key, form_version, village_id, title, status, source, submitted_at)
         VALUES ('kien_truc', '1.0', $1, 'Audit Target Survey', 'submitted', 'admin', now())
         RETURNING id`,
        [villageId],
      )
    ).rows[0].id;
  });

  afterAll(async () => {
    if (resourceId) {
      await pool.query(`DELETE FROM tourism_resources WHERE id = $1`, [resourceId]);
    }
    if (surveyId) {
      await pool.query(`DELETE FROM survey_records WHERE id = $1`, [surveyId]);
    }
    await ctx.cleanup();
    await pool.end();
  });

  it('records semantic audit events with correlation_id, sets 4.4 request_id to correlationId, and logs legacy_key + denied requests without leaking secrets', async () => {
    // 1. Bearer user: POST /admin/resources/:id/status (submit) -> semantic action 'resource.submit' + 4.4 request_id = correlationId
    const corrSubmit = crypto.randomUUID();
    const submitRes = await fetch(`${ctx.baseUrl}/api/admin/resources/${resourceId}/status`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${owner.token}`,
        'Content-Type': 'application/json',
        'X-Correlation-Id': corrSubmit,
      },
      body: JSON.stringify({ action: 'submit', revision: 1 }),
    });
    expect(submitRes.status).toBe(200);
    expect(submitRes.headers.get('x-correlation-id')).toBe(corrSubmit);

    const submitAudit = await waitForAuditRow(corrSubmit, 'resource.submit');
    expect(submitAudit.actor_kind).toBe('user');
    expect(submitAudit.actor_user_id).toBe(owner.userId);
    expect(submitAudit.target_type).toBe('resource');
    expect(submitAudit.target_id).toBe(resourceId);
    expect(submitAudit.outcome).toBe('success');
    expect(submitAudit.http_method).toBe('POST');
    expect(submitAudit.route).toBe('/api/admin/resources/:id/status');
    expect(submitAudit.status_code).toBe(200);

    // 4.4 tourism_resource_events.request_id should match req.correlationId when X-Request-Id was omitted
    const resEvents = await pool.query<{ request_id: string | null }>(
      `SELECT request_id FROM tourism_resource_events WHERE resource_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [resourceId],
    );
    expect(resEvents.rows[0]?.request_id).toBe(corrSubmit);

    // 2. Legacy key: POST /admin/surveys/:id/review (reject) -> semantic action 'contribution.reject', actor_kind = 'legacy_key'
    process.env.AUTH_LEGACY_ADMIN_KEY = 'enabled';
    const corrReview = crypto.randomUUID();
    const reviewRes = await fetch(`${ctx.baseUrl}/api/admin/surveys/${surveyId}/review`, {
      method: 'POST',
      headers: {
        'x-admin-key': env.adminImportKey!,
        'Content-Type': 'application/json',
        'X-Correlation-Id': corrReview,
      },
      body: JSON.stringify({ revision: 1, decision: 'reject', note: 'Kiểm thử nhật ký duyệt.' }),
    });
    expect(reviewRes.status).toBe(200);

    const reviewAudit = await waitForAuditRow(corrReview, 'contribution.reject');
    expect(reviewAudit.actor_kind).toBe('legacy_key');
    expect(reviewAudit.actor_user_id).toBeNull();
    expect(reviewAudit.actor_label).toBe('legacy_key');
    expect(reviewAudit.target_id).toBe(surveyId);
    expect(reviewAudit.outcome).toBe('success');

    // 3. Export: GET /admin/resource-exports.xlsx -> semantic action 'resource.export'
    const corrExport = crypto.randomUUID();
    const expRes = await fetch(
      `${ctx.baseUrl}/api/admin/resource-exports.xlsx?village=${villageId}`,
      {
        headers: {
          Authorization: `Bearer ${owner.token}`,
          'X-Correlation-Id': corrExport,
        },
      },
    );
    expect(expRes.status).toBe(200);
    await expRes.arrayBuffer();
    const exportAudit = await waitForAuditRow(corrExport, 'resource.export');
    expect(exportAudit.outcome).toBe('success');
    expect(exportAudit.actor_user_id).toBe(owner.userId);

    // 4. Denied GET 403 (tourist accessing admin route)
    const corrDeniedGet = crypto.randomUUID();
    const deniedGet = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      headers: {
        Authorization: `Bearer ${tourist.token}`,
        'X-Correlation-Id': corrDeniedGet,
      },
    });
    expect(deniedGet.status).toBe(403);
    const deniedGetAudit = await waitForAuditRow(corrDeniedGet);
    expect(deniedGetAudit.outcome).toBe('denied');
    expect(deniedGetAudit.status_code).toBe(403);
    expect(deniedGetAudit.actor_kind).toBe('user');
    expect(deniedGetAudit.actor_user_id).toBe(tourist.userId);

    // 5. Denied GET 401 (anonymous accessing admin route)
    const corrDeniedAnon = crypto.randomUUID();
    const deniedAnon = await fetch(`${ctx.baseUrl}/api/admin/resources`, {
      headers: { 'X-Correlation-Id': corrDeniedAnon },
    });
    expect(deniedAnon.status).toBe(401);
    const deniedAnonAudit = await waitForAuditRow(corrDeniedAnon);
    expect(deniedAnonAudit.outcome).toBe('denied');
    expect(deniedAnonAudit.status_code).toBe(401);
    expect(deniedAnonAudit.actor_kind).toBe('anonymous');
    expect(deniedAnonAudit.actor_user_id).toBeNull();
    expect(deniedAnonAudit.actor_label).toBeNull();

    // 6. Verify ZERO secret leakage (no Bearer token, no adminImportKey) in audit table
    const serialized = JSON.stringify([
      submitAudit,
      reviewAudit,
      exportAudit,
      deniedGetAudit,
      deniedAnonAudit,
    ]);
    expect(serialized).not.toContain(owner.token);
    expect(serialized).not.toContain(tourist.token);
    expect(serialized).not.toContain(env.adminImportKey!);
  });
});
