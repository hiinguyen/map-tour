import { describe, expect, it } from 'vitest';
import { pool } from './db.js';

describe('shared pg pool resilience', () => {
  it('survives the server terminating idle clients and serves the next query', async () => {
    // Check out several clients at once so the pool holds more than one idle connection afterwards.
    const clients = await Promise.all(Array.from({ length: 3 }, () => pool.connect()));
    const pids: number[] = [];
    for (const client of clients) {
      const res = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      pids.push(res.rows[0].pid);
    }
    clients.forEach((client) => client.release());
    expect(pool.idleCount).toBeGreaterThanOrEqual(3);

    // db.ts itself must handle pool errors; otherwise an idle-client error crashes the process.
    expect(pool.listenerCount('error')).toBeGreaterThanOrEqual(1);

    const errors: Error[] = [];
    const onError = (err: Error) => errors.push(err);
    pool.on('error', onError);
    try {
      // Terminate the backends behind the pool's other idle clients. The killer session is itself
      // one of those pooled clients, so it skips its own backend.
      const killer = await pool.connect();
      try {
        await killer.query(
          'SELECT pg_terminate_backend(pid) FROM unnest($1::int[]) AS pid WHERE pid <> pg_backend_pid()',
          [pids],
        );
      } finally {
        killer.release();
      }
      await expect.poll(() => errors.length, { timeout: 5000 }).toBeGreaterThanOrEqual(1);

      const res = await pool.query<{ ok: number }>('SELECT 1 AS ok');
      expect(res.rows[0].ok).toBe(1);
    } finally {
      pool.off('error', onError);
    }
  });
});
