import { Pool } from 'pg';
import { env } from './env.js';

export const pool = new Pool({
  host: env.postgresHost,
  port: env.postgresPort,
  database: env.postgresDb,
  user: env.postgresUser,
  password: env.postgresPassword,
});

// An idle client can be closed by the server (restart, fast shutdown, pg_terminate_backend).
// pg-pool re-emits that as an 'error' event on the pool; without a listener Node treats it as
// unhandled and the whole API process exits. The pool discards the broken client and opens a
// new one on the next query, so logging is enough here.
pool.on('error', (err) => {
  console.error(`PostgreSQL idle client error (client discarded): ${err.message}`);
});
