# Least-privilege database roles

Today the API and the chatbot connect to PostgreSQL as the database superuser. This folder holds the SQL and the
tooling to move them to dedicated roles, one service at a time, with a rollback for every step.

| Role | Login | Purpose |
|---|---|---|
| `map_tour_owner` | no | Owns every table, sequence and function in `public`. |
| `map_tour_migrator` | yes | Runs migrations; its sessions act as `map_tour_owner`. |
| `map_tour_api` | yes | API runtime: SELECT/INSERT/UPDATE/DELETE only. No DDL, no TRUNCATE. Cannot change `iam_audit_events` rows or write `schema_migrations`. |
| `map_tour_chatbot_ro` | yes | Chatbot: SELECT on the 9 public content tables, `default_transaction_read_only=on` server-side. |
| superuser (unchanged) | yes | Break-glass administration through the container socket. |

## Files

| File | What it does |
|---|---|
| `00_preflight.sql` | Read-only snapshot: cluster, ledger, roles, owners, sessions, PUBLIC and default privileges. |
| `10_apply.sql` | Creates or updates the roles, ownership and grants. Idempotent, one transaction, `lock_timeout 5s`. Creates no passwords. |
| `20_verify.sql` | Read-only assertions; raises on the first deviation. |
| `90_rollback.sql` | Returns ownership to the caller and drops the four roles. Run only after every service is switched back. |
| `db-role-cutover.sh` | Staged operations: `preflight`, `create-roles`, `set-password`, `switch-chatbot`, `switch-api`, `rollback-*`, `rotate-admin`, `verify`, `status`, plus `--dry-run`. |
| `compose.db-roles.yml` | Overlay added by `switch-api`: the API reads `API_DB_USER`/`API_DB_PASSWORD`, so `POSTGRES_USER` keeps naming the superuser. |
| `db-role-cutover.conf.example` | Configuration template (names and paths only). Keep the real file outside the repository, mode 0600. |

## Order of operations

1. `preflight`
2. `create-roles`. No service is touched.
3. `set-password` for each of `map_tour_chatbot_ro`, `map_tour_api` and `map_tour_migrator`.
4. `switch-chatbot`. Only the chatbot service is recreated. If it is unhealthy, the step rolls itself back.
5. `switch-api`. Only the API service is recreated (about 1.5 s of failed requests in the rehearsal). If it is unhealthy, the step rolls itself back.
6. `rotate-admin`. Refused while any TCP client or container still uses the superuser. Needs no restart.
7. From now on, run migrations as `map_tour_migrator`. After a restore made without privileges, re-run `10_apply.sql`.

Guarantees:

- Secrets are never printed and never placed on a command line.
- PostgreSQL receives SCRAM verifiers, not cleartext passwords.
- `NOLOGIN` roles are never re-enabled.
- The PostgreSQL container and all other containers are never restarted.

## Tests

- `npm --prefix map-tour/server test` includes `src/dbRoles.int.test.ts`. It builds a database at migration 024, applies, verifies, lets the migrator apply 025, then rolls back and re-applies.
- `npm --prefix map-tour/server run test:least-privilege` runs every runtime integration test with the API connected as `map_tour_api`.
