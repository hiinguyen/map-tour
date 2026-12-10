import type {
  Queryable,
  WorkRevisionEventRow,
  WorkRevisionRow,
  WorkRevisionState,
} from './types.js';

export interface CreateWorkRevisionInput {
  workId: string;
  revisionNo?: number;
  state?: WorkRevisionState;
  content?: Record<string, unknown> | null;
  contentSha256?: string | null;
  createdBy?: string | null;
  reason?: string | null;
}

export interface TransitionWorkRevisionStateInput {
  revisionId: string;
  expectedFromState?: WorkRevisionState;
  toState: WorkRevisionState;
  actorUserId?: string | null;
  reason?: string | null;
  content?: Record<string, unknown> | null;
  contentSha256?: string | null;
  submittedBy?: string | null;
  submittedAt?: Date | null;
  reviewStartedBy?: string | null;
  reviewStartedAt?: Date | null;
  decidedBy?: string | null;
  decidedAt?: Date | null;
  decisionReason?: string | null;
  publishedBy?: string | null;
  publishedAt?: Date | null;
}

const WORK_REVISION_COLS = `
  id, work_id, revision_no, state, content, content_sha256,
  created_by, submitted_by, submitted_at, review_started_by, review_started_at,
  decided_by, decided_at, decision_reason, published_by, published_at,
  created_at, updated_at
`;

const WORK_REVISION_EVENT_COLS = `
  id, revision_id, from_state, to_state, actor_user_id, reason, created_at
`;

export async function createWorkRevision(
  db: Queryable,
  input: CreateWorkRevisionInput,
): Promise<{ revision: WorkRevisionRow; event: WorkRevisionEventRow }> {
  const initialState: WorkRevisionState = input.state ?? 'draft';
  let revisionNo = input.revisionNo;
  if (revisionNo === undefined) {
    const nextRes = await db.query<{ next_no: number }>(
      `SELECT COALESCE(MAX(revision_no), 0)::int + 1 AS next_no
         FROM work_revisions
        WHERE work_id = $1`,
      [input.workId],
    );
    revisionNo = nextRes.rows[0].next_no;
  }

  const revRes = await db.query<WorkRevisionRow>(
    `INSERT INTO work_revisions (
       work_id, revision_no, state, content, content_sha256, created_by
     )
     VALUES ($1, $2, $3, $4::jsonb, $5, $6)
     RETURNING ${WORK_REVISION_COLS}`,
    [
      input.workId,
      revisionNo,
      initialState,
      input.content ? JSON.stringify(input.content) : null,
      input.contentSha256 ?? null,
      input.createdBy ?? null,
    ],
  );
  const revision = revRes.rows[0];

  const evtRes = await db.query<WorkRevisionEventRow>(
    `INSERT INTO work_revision_events (revision_id, from_state, to_state, actor_user_id, reason)
     VALUES ($1, NULL, $2, $3, $4)
     RETURNING ${WORK_REVISION_EVENT_COLS}`,
    [revision.id, initialState, input.createdBy ?? null, input.reason ?? null],
  );

  return { revision, event: evtRes.rows[0] };
}

export async function getWorkRevisionById(
  db: Queryable,
  revisionId: string,
): Promise<WorkRevisionRow | null> {
  const result = await db.query<WorkRevisionRow>(
    `SELECT ${WORK_REVISION_COLS}
       FROM work_revisions
      WHERE id = $1`,
    [revisionId],
  );
  return result.rows[0] ?? null;
}

export async function getOpenRevisionForWork(
  db: Queryable,
  workId: string,
): Promise<WorkRevisionRow | null> {
  const result = await db.query<WorkRevisionRow>(
    `SELECT ${WORK_REVISION_COLS}
       FROM work_revisions
      WHERE work_id = $1
        AND state IN ('draft', 'submitted', 'in_review')`,
    [workId],
  );
  return result.rows[0] ?? null;
}

export async function getPublishedRevisionForWork(
  db: Queryable,
  workId: string,
): Promise<WorkRevisionRow | null> {
  const result = await db.query<WorkRevisionRow>(
    `SELECT ${WORK_REVISION_COLS}
       FROM work_revisions
      WHERE work_id = $1
        AND state = 'published'`,
    [workId],
  );
  return result.rows[0] ?? null;
}

export async function listWorkRevisionEvents(
  db: Queryable,
  revisionId: string,
): Promise<WorkRevisionEventRow[]> {
  const result = await db.query<WorkRevisionEventRow>(
    `SELECT ${WORK_REVISION_EVENT_COLS}
       FROM work_revision_events
      WHERE revision_id = $1
      ORDER BY created_at ASC, id ASC`,
    [revisionId],
  );
  return result.rows;
}

/**
 * Transitions a revision's state and appends a corresponding immutable work_revision_events row.
 * Caller should invoke inside a database transaction so the UPDATE and event INSERT commit atomically.
 * Returns null if the revision does not exist or does not match expectedFromState.
 */
export async function transitionWorkRevisionState(
  db: Queryable,
  input: TransitionWorkRevisionStateInput,
): Promise<{ revision: WorkRevisionRow; event: WorkRevisionEventRow } | null> {
  const currentRes = await db.query<{ state: WorkRevisionState }>(
    `SELECT state
       FROM work_revisions
      WHERE id = $1
      FOR UPDATE`,
    [input.revisionId],
  );
  if (currentRes.rowCount === 0) {
    return null;
  }

  const fromState = currentRes.rows[0].state;
  if (input.expectedFromState !== undefined && fromState !== input.expectedFromState) {
    return null;
  }

  const setClauses: string[] = ['state = $2'];
  const params: unknown[] = [input.revisionId, input.toState];

  const pushField = (column: string, value: unknown, cast = ''): void => {
    params.push(value);
    setClauses.push(`${column} = $${params.length}${cast}`);
  };

  if (input.content !== undefined) {
    pushField('content', input.content ? JSON.stringify(input.content) : null, '::jsonb');
  }
  if (input.contentSha256 !== undefined) {
    pushField('content_sha256', input.contentSha256);
  }
  if (input.submittedBy !== undefined) {
    pushField('submitted_by', input.submittedBy);
  }
  if (input.submittedAt !== undefined) {
    pushField('submitted_at', input.submittedAt);
  }
  if (input.reviewStartedBy !== undefined) {
    pushField('review_started_by', input.reviewStartedBy);
  }
  if (input.reviewStartedAt !== undefined) {
    pushField('review_started_at', input.reviewStartedAt);
  }
  if (input.decidedBy !== undefined) {
    pushField('decided_by', input.decidedBy);
  }
  if (input.decidedAt !== undefined) {
    pushField('decided_at', input.decidedAt);
  }
  if (input.decisionReason !== undefined) {
    pushField('decision_reason', input.decisionReason);
  }
  if (input.publishedBy !== undefined) {
    pushField('published_by', input.publishedBy);
  }
  if (input.publishedAt !== undefined) {
    pushField('published_at', input.publishedAt);
  }

  const updatedRes = await db.query<WorkRevisionRow>(
    `UPDATE work_revisions
        SET ${setClauses.join(', ')}
      WHERE id = $1
     RETURNING ${WORK_REVISION_COLS}`,
    params,
  );
  const revision = updatedRes.rows[0];

  const eventRes = await db.query<WorkRevisionEventRow>(
    `INSERT INTO work_revision_events (revision_id, from_state, to_state, actor_user_id, reason)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING ${WORK_REVISION_EVENT_COLS}`,
    [
      revision.id,
      fromState,
      input.toState,
      input.actorUserId ?? null,
      input.reason ?? null,
    ],
  );

  return { revision, event: eventRes.rows[0] };
}
