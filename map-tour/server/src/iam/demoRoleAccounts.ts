import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as OTPAuth from 'otpauth';
import type { Pool } from 'pg';
import { bootstrapOwner } from './bootstrapOwner.js';

export const LOCAL_TEST_DB_MARKER = 'map-tour-local-test';
export const DEMO_NAME_PREFIX = '[Kiểm thử]';

const MFA_ISSUER = 'Map-Tour';
const TOTP_DIGITS = 6;
const TOTP_PERIOD_SECONDS = 30;

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const FALLBACK_REPO_ROOT = path.resolve(THIS_DIR, '../../../..');

export type DemoAccountStatus = 'created' | 'unchanged' | 'skipped';

export interface DemoAccountMfaCredentials {
  totpSecret: string;
  recoveryCodes: string[];
}

export interface DemoAccountCredentialEntry {
  id: string;
  email: string;
  role: string;
  portal: '/dang-nhap' | '/admin/login';
  password: string;
  mfa: DemoAccountMfaCredentials | null;
  scope: string;
}

export interface DemoCredentialsFile {
  marker: string;
  createdAt: string;
  baseUrl: string;
  accounts: DemoAccountCredentialEntry[];
}

export interface DemoAccountRunOutcome {
  id: string;
  email: string;
  role: string;
  portal: '/dang-nhap' | '/admin/login';
  status: DemoAccountStatus;
  detail?: string;
}

export interface SeedRoleAccountsOptions {
  pool: Pool;
  baseUrl: string;
  credentialsFile: string;
  dbHost: string;
  isEmbeddedLocalCluster?: boolean;
  nodeEnv?: string;
  repoRoot?: string;
  writeStdout?: (line: string) => void;
}

export interface SeedRoleAccountsResult {
  credentialsFile: string;
  outcomes: DemoAccountRunOutcome[];
  village: { id: string; slug: string; name: string };
}

interface DemoAccountSpec {
  id: string;
  email: string;
  fullName: string;
  role: string;
  portal: '/dang-nhap' | '/admin/login';
  kind:
    | 'tourist'
    | 'resident'
    | 'merchant'
    | 'tour_operator'
    | 'gov_officer'
    | 'owner'
    | 'admin_profile';
  profileCode?: 'SYSTEM_ADMIN' | 'CONTENT_MODERATOR' | 'DATA_EDITOR' | 'DATA_AI_OPERATOR';
  tenantName?: string;
  needsMfa: boolean;
}

export const DEMO_ACCOUNT_SPECS: readonly DemoAccountSpec[] = [
  {
    id: 'T01',
    email: 'demo.tourist@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Du khách`,
    role: 'ROLE_TOURIST',
    portal: '/dang-nhap',
    kind: 'tourist',
    needsMfa: false,
  },
  {
    id: 'T02',
    email: 'demo.resident@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Người dân`,
    role: 'ROLE_RESIDENT',
    portal: '/dang-nhap',
    kind: 'resident',
    needsMfa: false,
  },
  {
    id: 'T03',
    email: 'demo.merchant@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Hộ kinh doanh`,
    role: 'ROLE_MERCHANT',
    portal: '/dang-nhap',
    kind: 'merchant',
    tenantName: `${DEMO_NAME_PREFIX} Hộ kinh doanh`,
    needsMfa: false,
  },
  {
    id: 'T04',
    email: 'demo.tour@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Đơn vị lữ hành`,
    role: 'ROLE_TOUR_OPERATOR',
    portal: '/dang-nhap',
    kind: 'tour_operator',
    tenantName: `${DEMO_NAME_PREFIX} Đơn vị lữ hành`,
    needsMfa: false,
  },
  {
    id: 'T05',
    email: 'demo.officer@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Cán bộ cơ quan quản lý`,
    role: 'ROLE_GOV_OFFICER',
    portal: '/admin/login',
    kind: 'gov_officer',
    needsMfa: false,
  },
  {
    id: 'T06',
    email: 'demo.owner@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Chủ sở hữu hệ thống`,
    role: 'OWNER',
    portal: '/admin/login',
    kind: 'owner',
    needsMfa: true,
  },
  {
    id: 'T07',
    email: 'demo.admin@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Quản trị hệ thống`,
    role: 'SYSTEM_ADMIN',
    portal: '/admin/login',
    kind: 'admin_profile',
    profileCode: 'SYSTEM_ADMIN',
    needsMfa: true,
  },
  {
    id: 'T08',
    email: 'demo.reviewer@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Kiểm duyệt nội dung`,
    role: 'CONTENT_MODERATOR',
    portal: '/admin/login',
    kind: 'admin_profile',
    profileCode: 'CONTENT_MODERATOR',
    needsMfa: true,
  },
  {
    id: 'T09',
    email: 'demo.editor@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Biên tập viên dữ liệu`,
    role: 'DATA_EDITOR',
    portal: '/admin/login',
    kind: 'admin_profile',
    profileCode: 'DATA_EDITOR',
    needsMfa: true,
  },
  {
    id: 'T10',
    email: 'demo.ai@maptour.test',
    fullName: `${DEMO_NAME_PREFIX} Vận hành dữ liệu & AI`,
    role: 'DATA_AI_OPERATOR',
    portal: '/admin/login',
    kind: 'admin_profile',
    profileCode: 'DATA_AI_OPERATOR',
    needsMfa: true,
  },
] as const;

export function resolveGitRepoTopLevel(startDir = THIS_DIR): string {
  try {
    const output = execFileSync('git', ['rev-parse', '--show-toplevel'], {
      cwd: startDir,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (output) {
      return path.resolve(output);
    }
  } catch {
    // fall back to static repo root calculation
  }
  return FALLBACK_REPO_ROOT;
}

async function resolvePathThroughExistingAncestor(targetPath: string): Promise<string> {
  const abs = path.resolve(targetPath);
  const trailing: string[] = [];
  let cursor = abs;

  while (true) {
    try {
      const real = await fs.realpath(cursor);
      return trailing.length === 0 ? real : path.join(real, ...trailing.reverse());
    } catch {
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        return abs;
      }
      trailing.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export async function assertPathOutsideRepo(
  targetPath: string,
  repoRoot?: string,
): Promise<string> {
  if (!targetPath || !targetPath.trim()) {
    throw new Error('Credentials file path is required.');
  }
  const effectiveRepoRoot = repoRoot ? path.resolve(repoRoot) : resolveGitRepoTopLevel();
  const [realRepoRoot, realTarget] = await Promise.all([
    resolvePathThroughExistingAncestor(effectiveRepoRoot),
    resolvePathThroughExistingAncestor(targetPath),
  ]);

  const rel = path.relative(realRepoRoot, realTarget);
  const isInside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  if (isInside) {
    throw new Error(
      `Refusing credentials path inside the git repository: "${targetPath}". Choose a path outside "${realRepoRoot}" (for example under /tmp or $HOME).`,
    );
  }
  return path.resolve(targetPath);
}

export async function queryCurrentDatabaseMarker(pool: Pool): Promise<string | null> {
  const res = await pool.query<{ marker: string | null }>(
    `SELECT COALESCE(
              pg_catalog.shobj_description(d.oid, 'pg_database'),
              pg_catalog.obj_description(d.oid, 'pg_database')
            ) AS marker
       FROM pg_catalog.pg_database d
      WHERE d.datname = current_database()`,
  );
  return res.rows[0]?.marker ?? null;
}

export async function assertDemoSeederGuards(options: {
  pool: Pool;
  credentialsFile: string;
  dbHost: string;
  isEmbeddedLocalCluster?: boolean;
  nodeEnv?: string;
  repoRoot?: string;
}): Promise<string> {
  const effectiveNodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  if (effectiveNodeEnv === 'production') {
    throw new Error('Refusing to seed demo role accounts when NODE_ENV=production.');
  }

  const normalizedHost = options.dbHost.trim().toLowerCase();
  const isLoopback =
    normalizedHost === '127.0.0.1' || normalizedHost === 'localhost' || normalizedHost === '::1';
  if (!isLoopback || options.isEmbeddedLocalCluster === false) {
    throw new Error(
      `Refusing to seed demo role accounts on non-local database host "${options.dbHost}". Only the local embedded cluster is allowed.`,
    );
  }

  const marker = await queryCurrentDatabaseMarker(options.pool);
  if (marker !== LOCAL_TEST_DB_MARKER) {
    throw new Error(
      `Refusing to seed demo role accounts: database marker is "${marker ?? '(none)'}", expected "${LOCAL_TEST_DB_MARKER}".`,
    );
  }

  return assertPathOutsideRepo(options.credentialsFile, options.repoRoot);
}

function generateStrongDemoPassword(): string {
  // 24 random URL-safe chars (144 bits entropy, >= 20 chars, satisfies IAM password policy)
  return `Mt!${crypto.randomBytes(18).toString('base64url')}`;
}

export function generateTotpCodeForTimestamp(
  secretBase32: string,
  label: string,
  timestampMs = Date.now(),
): { code: string; secondsRemaining: number; step: number } {
  const totp = new OTPAuth.TOTP({
    issuer: MFA_ISSUER,
    label,
    algorithm: 'SHA1',
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
  const step = Math.floor(timestampMs / 1000 / TOTP_PERIOD_SECONDS);
  const code = totp.generate({ timestamp: timestampMs });
  const secondsRemaining =
    TOTP_PERIOD_SECONDS - (Math.floor(timestampMs / 1000) % TOTP_PERIOD_SECONDS);
  return { code, secondsRemaining, step };
}

async function apiJson<T>(
  baseUrl: string,
  pathname: string,
  init?: {
    method?: string;
    token?: string;
    body?: unknown;
  },
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = {};
  if (init?.token) {
    headers.Authorization = `Bearer ${init.token}`;
  }
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: init?.method ?? 'GET',
    headers,
    ...(init?.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
  const text = await response.text();
  let data: T;
  try {
    data = (text ? JSON.parse(text) : {}) as T;
  } catch {
    data = { raw: text } as unknown as T;
  }
  return { status: response.status, data };
}

interface LoginUserDto {
  id: string;
  email: string;
  roles: string[];
  adminProfiles: Array<{ code: string; scopeType: string; villageIds: string[] }>;
  tenants: Array<{ id: string; kind: string; name: string; status: string; memberRole: string }>;
  jurisdiction?: Array<{ id: string; name: string; slug: string }>;
  mfaEnabled?: boolean;
  mfaEnrollmentRequired?: boolean;
}

interface ApiLoginResponse {
  accessToken?: string;
  user?: LoginUserDto;
  mfaRequired?: boolean;
  challengeToken?: string;
  error?: { code?: string; message?: string };
}

async function loginViaApi(
  baseUrl: string,
  email: string,
  password: string,
  totpSecret: string | null,
  usedStepsBySecret: Map<string, number>,
): Promise<{ ok: true; accessToken: string; user: LoginUserDto } | { ok: false; status: number }> {
  const loginRes = await apiJson<ApiLoginResponse>(baseUrl, '/api/v1/auth/login', {
    method: 'POST',
    body: { email, password },
  });
  if (loginRes.status !== 200) {
    return { ok: false, status: loginRes.status };
  }
  if (loginRes.data.mfaRequired && loginRes.data.challengeToken) {
    if (!totpSecret) {
      return { ok: false, status: 401 };
    }
    const currentStep = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS);
    const prevStep = usedStepsBySecret.get(totpSecret);
    // Confirm uses (currentStep - 1), so login tries currentStep first, falling back to currentStep + 1
    // if currentStep was already consumed in an immediate back-to-back run within the same 30s window.
    const candidateSteps = [currentStep, currentStep + 1].filter(
      (s) => prevStep === undefined || s > prevStep,
    );
    let lastStatus = 401;
    for (const chosenStep of candidateSteps) {
      const { code } = generateTotpCodeForTimestamp(
        totpSecret,
        email,
        chosenStep * TOTP_PERIOD_SECONDS * 1000,
      );
      const verifyRes = await apiJson<ApiLoginResponse>(baseUrl, '/api/v1/auth/mfa/verify', {
        method: 'POST',
        body: { challengeToken: loginRes.data.challengeToken, code },
      });
      if (verifyRes.status === 200 && verifyRes.data.accessToken && verifyRes.data.user) {
        usedStepsBySecret.set(totpSecret, chosenStep);
        return {
          ok: true,
          accessToken: verifyRes.data.accessToken,
          user: verifyRes.data.user,
        };
      }
      lastStatus = verifyRes.status;
      if (verifyRes.status !== 401) {
        break;
      }
    }
    return { ok: false, status: lastStatus };
  }

  if (!loginRes.data.accessToken || !loginRes.data.user) {
    return { ok: false, status: 500 };
  }
  return {
    ok: true,
    accessToken: loginRes.data.accessToken,
    user: loginRes.data.user,
  };
}

async function enrollTotpViaApi(
  baseUrl: string,
  accessToken: string,
  email: string,
  currentPassword: string,
  usedStepsBySecret: Map<string, number>,
): Promise<DemoAccountMfaCredentials> {
  const setupRes = await apiJson<{
    otpauthUri?: string;
    secretBase32?: string;
    error?: { code?: string; message?: string };
  }>(baseUrl, '/api/v1/users/me/mfa/totp/setup', {
    method: 'POST',
    token: accessToken,
    body: { currentPassword },
  });
  if (setupRes.status !== 200 || !setupRes.data.secretBase32) {
    throw new Error(
      `Failed to start TOTP setup for ${email} (HTTP ${setupRes.status}: ${setupRes.data.error?.code ?? 'unknown'}).`,
    );
  }
  const secretBase32 = setupRes.data.secretBase32;
  // Confirm using step (currentStep - 1) so the current live TOTP step remains immediately usable
  const confirmStep = Math.floor(Date.now() / 1000 / TOTP_PERIOD_SECONDS) - 1;
  const { code } = generateTotpCodeForTimestamp(
    secretBase32,
    email,
    confirmStep * TOTP_PERIOD_SECONDS * 1000,
  );
  const confirmRes = await apiJson<{
    recoveryCodes?: string[];
    error?: { code?: string; message?: string };
  }>(baseUrl, '/api/v1/users/me/mfa/totp/confirm', {
    method: 'POST',
    token: accessToken,
    body: { code },
  });
  if (confirmRes.status !== 200 || !Array.isArray(confirmRes.data.recoveryCodes)) {
    throw new Error(
      `Failed to confirm TOTP setup for ${email} (HTTP ${confirmRes.status}: ${confirmRes.data.error?.code ?? 'unknown'}).`,
    );
  }
  usedStepsBySecret.set(secretBase32, confirmStep);
  return {
    totpSecret: secretBase32,
    recoveryCodes: confirmRes.data.recoveryCodes,
  };
}

async function loadExistingCredentialsFile(filePath: string): Promise<DemoCredentialsFile | null> {
  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<DemoCredentialsFile>;
    if (!Array.isArray(parsed.accounts)) {
      return null;
    }
    return {
      marker: parsed.marker ?? LOCAL_TEST_DB_MARKER,
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      baseUrl: parsed.baseUrl ?? '',
      accounts: parsed.accounts,
    };
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return null;
    }
    throw new Error(`Failed to parse existing credentials file "${filePath}".`);
  }
}

async function writeCredentialsFileSecurely(
  filePath: string,
  payload: DemoCredentialsFile,
): Promise<void> {
  const parentDir = path.dirname(filePath);
  let parentExisted = true;
  try {
    await fs.access(parentDir);
  } catch {
    parentExisted = false;
  }
  if (!parentExisted) {
    await fs.mkdir(parentDir, { recursive: true, mode: 0o700 });
    await fs.chmod(parentDir, 0o700);
  }
  await fs.writeFile(filePath, `${JSON.stringify(payload, null, 2)}\n`, {
    encoding: 'utf-8',
    mode: 0o600,
  });
  await fs.chmod(filePath, 0o600);
}

async function findUserInDbByEmail(pool: Pool, email: string): Promise<{ id: string } | null> {
  const res = await pool.query<{ id: string }>(
    `SELECT id FROM users WHERE email_normalized = lower($1) LIMIT 1`,
    [email.trim()],
  );
  return res.rows[0] ?? null;
}

async function findActiveOwnerInDb(pool: Pool): Promise<{ userId: string; email: string } | null> {
  const res = await pool.query<{ user_id: string; email: string }>(
    `SELECT u.id AS user_id, u.email
       FROM admin_grants g
       JOIN users u ON u.id = g.user_id
      WHERE g.profile_code = 'OWNER'
        AND g.status = 'active'
        AND u.status = 'active'
      LIMIT 1`,
  );
  if (!res.rows[0]) return null;
  return { userId: res.rows[0].user_id, email: res.rows[0].email };
}

async function findUserViaOwnerApi(
  baseUrl: string,
  ownerToken: string,
  email: string,
): Promise<{ id: string; email: string }> {
  const res = await apiJson<{
    items?: Array<{ id: string; email: string }>;
    error?: { code?: string; message?: string };
  }>(baseUrl, `/api/v1/users?q=${encodeURIComponent(email)}&page=1&pageSize=20`, {
    token: ownerToken,
  });
  if (res.status !== 200 || !Array.isArray(res.data.items)) {
    throw new Error(
      `Owner failed to look up user ${email} via API (HTTP ${res.status}: ${res.data.error?.code ?? 'unknown'}).`,
    );
  }
  const match = res.data.items.find(
    (item) => item.email.toLowerCase() === email.toLowerCase(),
  );
  if (!match) {
    throw new Error(`Registered user ${email} was not found via GET /api/v1/users.`);
  }
  return match;
}

function scopeLabelForSpec(spec: DemoAccountSpec, villageSlug: string): string {
  switch (spec.kind) {
    case 'tourist':
      return 'public';
    case 'resident':
      return `village:${villageSlug}`;
    case 'merchant':
      return `tenant:merchant (${villageSlug})`;
    case 'tour_operator':
      return `tenant:tour_operator (${villageSlug})`;
    case 'gov_officer':
      return `village:${villageSlug}`;
    case 'owner':
    case 'admin_profile':
      return 'global';
  }
}

export function formatSeedSummaryTable(
  outcomes: readonly DemoAccountRunOutcome[],
  credentialsFile: string,
): string {
  const headers = ['ID', 'Email', 'Role', 'Portal', 'Status', 'Detail'];
  const rows = outcomes.map((o) => [
    o.id,
    o.email,
    o.role,
    o.portal,
    o.status,
    o.detail ?? '',
  ]);
  const widths = headers.map((h, i) =>
    Math.max(h.length, ...rows.map((r) => r[i].length)),
  );
  const formatRow = (cols: string[]) =>
    cols.map((c, i) => c.padEnd(widths[i])).join(' | ').trimEnd();
  const separator = widths.map((w) => '-'.repeat(w)).join('-+-');

  return [
    `Demo role accounts (credentials saved to ${credentialsFile}, mode 0600):`,
    formatRow(headers),
    separator,
    ...rows.map(formatRow),
  ].join('\n');
}

export async function seedRoleAccounts(
  options: SeedRoleAccountsOptions,
): Promise<SeedRoleAccountsResult> {
  const resolvedCredsPath = await assertDemoSeederGuards({
    pool: options.pool,
    credentialsFile: options.credentialsFile,
    dbHost: options.dbHost,
    isEmbeddedLocalCluster: options.isEmbeddedLocalCluster,
    nodeEnv: options.nodeEnv,
    repoRoot: options.repoRoot,
  });

  const baseUrl = options.baseUrl.replace(/\/+$/, '');

  // Check registration policy via real HTTP API (never mutate AUTH_REGISTRATION_OPEN)
  const configRes = await apiJson<{ registrationOpen?: boolean }>(baseUrl, '/api/v1/auth/config');
  if (configRes.status !== 200) {
    throw new Error(`Failed to read /api/v1/auth/config (HTTP ${configRes.status}).`);
  }
  if (configRes.data.registrationOpen !== true) {
    throw new Error(
      'Refusing to seed demo role accounts: registration is closed (AUTH_REGISTRATION_OPEN=false).',
    );
  }

  // Pick first village sorted by slug via real HTTP API
  const villagesRes = await apiJson<Array<{ id: string; slug: string; name: string }>>(
    baseUrl,
    '/api/villages',
  );
  if (villagesRes.status !== 200 || !Array.isArray(villagesRes.data) || villagesRes.data.length === 0) {
    throw new Error('Failed to load villages from /api/villages; at least one village is required.');
  }
  const sortedVillages = [...villagesRes.data].sort((a, b) => a.slug.localeCompare(b.slug));
  const firstVillage = sortedVillages[0];

  const existingFile = await loadExistingCredentialsFile(resolvedCredsPath);
  const existingByEmail = new Map<string, DemoAccountCredentialEntry>();
  for (const entry of existingFile?.accounts ?? []) {
    existingByEmail.set(entry.email.toLowerCase(), entry);
  }

  const usedStepsBySecret = new Map<string, number>();
  const finalEntriesById = new Map<string, DemoAccountCredentialEntry>();
  const outcomesById = new Map<string, DemoAccountRunOutcome>();

  // -------------------------------------------------------------------------
  // Step 1: Bootstrap or authenticate T06 (Owner) first
  // -------------------------------------------------------------------------
  const ownerSpec = DEMO_ACCOUNT_SPECS.find((s) => s.kind === 'owner')!;
  const existingOwnerCred = existingByEmail.get(ownerSpec.email.toLowerCase());
  const dbActiveOwner = await findActiveOwnerInDb(options.pool);
  const dbOwnerUser = await findUserInDbByEmail(options.pool, ownerSpec.email);

  let ownerToken: string;

  if (existingOwnerCred && dbOwnerUser) {
    // Idempotent check: verify stored Owner credentials work via real HTTP API
    const loginAttempt = await loginViaApi(
      baseUrl,
      ownerSpec.email,
      existingOwnerCred.password,
      existingOwnerCred.mfa?.totpSecret ?? null,
      usedStepsBySecret,
    );
    if (!loginAttempt.ok) {
      throw new Error(
        `Existing Owner "${ownerSpec.email}" could not log in with credentials from "${resolvedCredsPath}". Refusing to reset or create a second Owner.`,
      );
    }
    let ownerMfa = existingOwnerCred.mfa;
    let ownerStatus: DemoAccountStatus = 'unchanged';
    if (!loginAttempt.user.mfaEnabled) {
      ownerMfa = await enrollTotpViaApi(
        baseUrl,
        loginAttempt.accessToken,
        ownerSpec.email,
        existingOwnerCred.password,
        usedStepsBySecret,
      );
      ownerStatus = 'created';
    }
    ownerToken = loginAttempt.accessToken;
    finalEntriesById.set(ownerSpec.id, {
      ...existingOwnerCred,
      mfa: ownerMfa,
      scope: scopeLabelForSpec(ownerSpec, firstVillage.slug),
    });
    outcomesById.set(ownerSpec.id, {
      id: ownerSpec.id,
      email: ownerSpec.email,
      role: ownerSpec.role,
      portal: ownerSpec.portal,
      status: ownerStatus,
    });
  } else if (dbActiveOwner) {
    throw new Error(
      `An active OWNER account (${dbActiveOwner.email}) already exists in this database, and matching credentials were not found in "${resolvedCredsPath}". Stopping without creating a second Owner.`,
    );
  } else if (dbOwnerUser) {
    throw new Error(
      `User "${ownerSpec.email}" already exists in this database without credentials in "${resolvedCredsPath}". Stopping without modifying it.`,
    );
  } else {
    // No active Owner exists -> bootstrap via CLI bootstrapOwner() function, then enroll MFA via HTTP API
    const ownerPassword = generateStrongDemoPassword();
    await bootstrapOwner(options.pool, {
      email: ownerSpec.email,
      fullName: ownerSpec.fullName,
      password: ownerPassword,
      nodeEnv: options.nodeEnv,
    });
    const loginAttempt = await loginViaApi(
      baseUrl,
      ownerSpec.email,
      ownerPassword,
      null,
      usedStepsBySecret,
    );
    if (!loginAttempt.ok) {
      throw new Error(`Newly bootstrapped Owner "${ownerSpec.email}" failed to log in via HTTP API.`);
    }
    const ownerMfa = await enrollTotpViaApi(
      baseUrl,
      loginAttempt.accessToken,
      ownerSpec.email,
      ownerPassword,
      usedStepsBySecret,
    );
    ownerToken = loginAttempt.accessToken;
    finalEntriesById.set(ownerSpec.id, {
      id: ownerSpec.id,
      email: ownerSpec.email,
      role: ownerSpec.role,
      portal: ownerSpec.portal,
      password: ownerPassword,
      mfa: ownerMfa,
      scope: scopeLabelForSpec(ownerSpec, firstVillage.slug),
    });
    outcomesById.set(ownerSpec.id, {
      id: ownerSpec.id,
      email: ownerSpec.email,
      role: ownerSpec.role,
      portal: ownerSpec.portal,
      status: 'created',
    });
  }

  // -------------------------------------------------------------------------
  // Step 2: Process remaining accounts (T01..T05, T07..T10) through real HTTP APIs
  // -------------------------------------------------------------------------
  for (const spec of DEMO_ACCOUNT_SPECS) {
    if (spec.kind === 'owner') continue;

    const existingCred = existingByEmail.get(spec.email.toLowerCase());
    const dbUser = await findUserInDbByEmail(options.pool, spec.email);
    const scope = scopeLabelForSpec(spec, firstVillage.slug);

    if (dbUser && !existingCred) {
      // User exists in DB but not in credentials file -> skip without resetting
      outcomesById.set(spec.id, {
        id: spec.id,
        email: spec.email,
        role: spec.role,
        portal: spec.portal,
        status: 'skipped',
        detail: 'exists, credentials unknown',
      });
      continue;
    }

    if (dbUser && existingCred) {
      // Idempotent path: verify user can log in with stored credentials; do nothing if complete
      const loginAttempt = await loginViaApi(
        baseUrl,
        spec.email,
        existingCred.password,
        existingCred.mfa?.totpSecret ?? null,
        usedStepsBySecret,
      );
      if (!loginAttempt.ok) {
        outcomesById.set(spec.id, {
          id: spec.id,
          email: spec.email,
          role: spec.role,
          portal: spec.portal,
          status: 'skipped',
          detail: 'exists, credentials unknown',
        });
        continue;
      }

      let changed = false;
      let mfaCreds = existingCred.mfa;
      const loggedUser = loginAttempt.user;

      // Ensure role/tenant/grant/MFA exist without duplicating anything
      if (spec.kind === 'merchant' || spec.kind === 'tour_operator') {
        const expectedKind = spec.kind;
        const hasTenant = loggedUser.tenants.some(
          (t) => t.kind === expectedKind && t.status === 'active',
        );
        if (!hasTenant) {
          const pending = loggedUser.tenants.find(
            (t) => t.kind === expectedKind && t.status === 'pending',
          );
          let tenantId = pending?.id;
          if (!tenantId) {
            const createT = await apiJson<{ tenant?: { id: string } }>(baseUrl, '/api/v1/tenants', {
              method: 'POST',
              token: loginAttempt.accessToken,
              body: {
                kind: expectedKind,
                name: spec.tenantName,
                villageSlug: firstVillage.slug,
              },
            });
            if (createT.status !== 201 || !createT.data.tenant?.id) {
              throw new Error(`Failed to create tenant for ${spec.email} (HTTP ${createT.status}).`);
            }
            tenantId = createT.data.tenant.id;
          }
          const approveT = await apiJson(baseUrl, `/api/v1/tenants/${tenantId}/decision`, {
            method: 'POST',
            token: ownerToken,
            body: { decision: 'approve', note: 'Phê duyệt tài khoản kiểm thử nội bộ' },
          });
          if (approveT.status !== 200) {
            throw new Error(`Failed to approve tenant for ${spec.email} (HTTP ${approveT.status}).`);
          }
          changed = true;
        }
      } else if (spec.kind === 'gov_officer') {
        const hasGovWithVillage =
          loggedUser.roles.includes('ROLE_GOV_OFFICER') &&
          (loggedUser.jurisdiction ?? []).some((v) => v.id === firstVillage.id);
        if (!hasGovWithVillage) {
          const roleRes = await apiJson(baseUrl, `/api/v1/users/${loggedUser.id}/roles`, {
            method: 'POST',
            token: ownerToken,
            body: {
              role: 'ROLE_GOV_OFFICER',
              villageIds: [firstVillage.id],
              reason: 'Phân công địa bàn cho tài khoản kiểm thử',
            },
          });
          if (roleRes.status !== 201 && roleRes.status !== 200) {
            throw new Error(`Failed to assign ROLE_GOV_OFFICER to ${spec.email} (HTTP ${roleRes.status}).`);
          }
          changed = true;
        }
      } else if (spec.kind === 'admin_profile' && spec.profileCode) {
        const hasProfile = loggedUser.adminProfiles.some((p) => p.code === spec.profileCode);
        if (!hasProfile && !loggedUser.mfaEnrollmentRequired) {
          const grantRes = await apiJson(baseUrl, `/api/v1/users/${loggedUser.id}/admin-grants`, {
            method: 'POST',
            token: ownerToken,
            body: {
              profileCode: spec.profileCode,
              scopeType: 'global',
              reason: `Cấp hồ sơ ${spec.profileCode} cho tài khoản kiểm thử`,
            },
          });
          if (grantRes.status !== 201) {
            throw new Error(
              `Failed to grant ${spec.profileCode} to ${spec.email} (HTTP ${grantRes.status}).`,
            );
          }
          changed = true;
        }
        if (spec.needsMfa && !loggedUser.mfaEnabled) {
          mfaCreds = await enrollTotpViaApi(
            baseUrl,
            loginAttempt.accessToken,
            spec.email,
            existingCred.password,
            usedStepsBySecret,
          );
          changed = true;
        }
      }

      finalEntriesById.set(spec.id, {
        ...existingCred,
        mfa: mfaCreds,
        scope,
      });
      outcomesById.set(spec.id, {
        id: spec.id,
        email: spec.email,
        role: spec.role,
        portal: spec.portal,
        status: changed ? 'created' : 'unchanged',
      });
      continue;
    }

    // Fresh creation path via real HTTP APIs
    const password = generateStrongDemoPassword();
    const accountType: 'tourist' | 'resident' = spec.kind === 'resident' ? 'resident' : 'tourist';
    const regRes = await apiJson<{ error?: { code?: string; message?: string } }>(
      baseUrl,
      '/api/v1/auth/register',
      {
        method: 'POST',
        body: {
          accountType,
          email: spec.email,
          password,
          fullName: spec.fullName,
          ...(accountType === 'resident' ? { villageSlug: firstVillage.slug } : {}),
        },
      },
    );
    if (regRes.status !== 202) {
      throw new Error(
        `Failed to register ${spec.email} (HTTP ${regRes.status}: ${regRes.data.error?.code ?? 'unknown'}).`,
      );
    }

    let mfaCreds: DemoAccountMfaCredentials | null = null;

    if (spec.kind === 'merchant' || spec.kind === 'tour_operator') {
      const userLogin = await loginViaApi(baseUrl, spec.email, password, null, usedStepsBySecret);
      if (!userLogin.ok) {
        throw new Error(`Newly registered user ${spec.email} failed to log in.`);
      }
      const createT = await apiJson<{ tenant?: { id: string } }>(baseUrl, '/api/v1/tenants', {
        method: 'POST',
        token: userLogin.accessToken,
        body: {
          kind: spec.kind,
          name: spec.tenantName,
          villageSlug: firstVillage.slug,
        },
      });
      if (createT.status !== 201 || !createT.data.tenant?.id) {
        throw new Error(`Failed to create tenant for ${spec.email} (HTTP ${createT.status}).`);
      }
      const approveT = await apiJson(
        baseUrl,
        `/api/v1/tenants/${createT.data.tenant.id}/decision`,
        {
          method: 'POST',
          token: ownerToken,
          body: { decision: 'approve', note: 'Phê duyệt tài khoản kiểm thử nội bộ' },
        },
      );
      if (approveT.status !== 200) {
        throw new Error(`Failed to approve tenant for ${spec.email} (HTTP ${approveT.status}).`);
      }
    } else if (spec.kind === 'gov_officer') {
      const targetUser = await findUserViaOwnerApi(baseUrl, ownerToken, spec.email);
      const roleRes = await apiJson(baseUrl, `/api/v1/users/${targetUser.id}/roles`, {
        method: 'POST',
        token: ownerToken,
        body: {
          role: 'ROLE_GOV_OFFICER',
          villageIds: [firstVillage.id],
          reason: 'Phân công địa bàn cho tài khoản kiểm thử',
        },
      });
      if (roleRes.status !== 201 && roleRes.status !== 200) {
        throw new Error(
          `Failed to assign ROLE_GOV_OFFICER to ${spec.email} (HTTP ${roleRes.status}).`,
        );
      }
    } else if (spec.kind === 'admin_profile' && spec.profileCode) {
      const targetUser = await findUserViaOwnerApi(baseUrl, ownerToken, spec.email);
      const grantRes = await apiJson(baseUrl, `/api/v1/users/${targetUser.id}/admin-grants`, {
        method: 'POST',
        token: ownerToken,
        body: {
          profileCode: spec.profileCode,
          scopeType: 'global',
          reason: `Cấp hồ sơ ${spec.profileCode} cho tài khoản kiểm thử`,
        },
      });
      if (grantRes.status !== 201) {
        throw new Error(
          `Failed to grant ${spec.profileCode} to ${spec.email} (HTTP ${grantRes.status}).`,
        );
      }
      const staffLogin = await loginViaApi(baseUrl, spec.email, password, null, usedStepsBySecret);
      if (!staffLogin.ok) {
        throw new Error(`Newly created staff user ${spec.email} failed to log in for MFA setup.`);
      }
      mfaCreds = await enrollTotpViaApi(
        baseUrl,
        staffLogin.accessToken,
        spec.email,
        password,
        usedStepsBySecret,
      );
    }

    finalEntriesById.set(spec.id, {
      id: spec.id,
      email: spec.email,
      role: spec.role,
      portal: spec.portal,
      password,
      mfa: mfaCreds,
      scope,
    });
    outcomesById.set(spec.id, {
      id: spec.id,
      email: spec.email,
      role: spec.role,
      portal: spec.portal,
      status: 'created',
    });
  }

  const orderedAccounts: DemoAccountCredentialEntry[] = [];
  const orderedOutcomes: DemoAccountRunOutcome[] = [];
  for (const spec of DEMO_ACCOUNT_SPECS) {
    const entry = finalEntriesById.get(spec.id);
    if (entry) {
      orderedAccounts.push(entry);
    }
    const outcome = outcomesById.get(spec.id);
    if (outcome) {
      orderedOutcomes.push(outcome);
    }
  }

  const filePayload: DemoCredentialsFile = {
    marker: LOCAL_TEST_DB_MARKER,
    createdAt: existingFile?.createdAt ?? new Date().toISOString(),
    baseUrl,
    accounts: orderedAccounts,
  };
  await writeCredentialsFileSecurely(resolvedCredsPath, filePayload);

  const summary = formatSeedSummaryTable(orderedOutcomes, resolvedCredsPath);
  const emit = options.writeStdout ?? ((line: string) => console.log(line));
  emit(summary);

  return {
    credentialsFile: resolvedCredsPath,
    outcomes: orderedOutcomes,
    village: firstVillage,
  };
}

export interface DemoTotpResult {
  email: string;
  code: string;
  secondsRemaining: number;
}

export async function computeTotpFromCredentialsFile(
  credentialsFile: string,
  email: string,
  options?: { repoRoot?: string; nowMs?: number },
): Promise<DemoTotpResult> {
  const safePath = await assertPathOutsideRepo(credentialsFile, options?.repoRoot);
  const raw = await fs.readFile(safePath, 'utf-8');
  const parsed = JSON.parse(raw) as Partial<DemoCredentialsFile>;
  if (!Array.isArray(parsed.accounts)) {
    throw new Error(`Invalid credentials file format: "${safePath}".`);
  }
  const normalizedTarget = email.trim().toLowerCase();
  const account = parsed.accounts.find((a) => a.email?.toLowerCase() === normalizedTarget);
  if (!account) {
    throw new Error(`Account "${email}" not found in credentials file "${safePath}".`);
  }
  if (!account.mfa?.totpSecret) {
    throw new Error(`Account "${account.email}" does not have TOTP MFA configured.`);
  }
  const { code, secondsRemaining } = generateTotpCodeForTimestamp(
    account.mfa.totpSecret,
    account.email,
    options?.nowMs ?? Date.now(),
  );
  return {
    email: account.email,
    code,
    secondsRemaining,
  };
}
