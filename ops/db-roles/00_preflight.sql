-- map-tour — read-only preflight for the database-role change. Changes nothing. Prints no secrets.
BEGIN TRANSACTION READ ONLY;
SELECT 'server', current_setting('server_version'), current_database(), (SELECT system_identifier FROM pg_control_system());
SELECT 'current_user', current_user, (SELECT rolsuper FROM pg_roles WHERE rolname = current_user);
SELECT 'ledger', count(*), max(filename) FROM schema_migrations;
SELECT 'role', rolname, rolcanlogin, rolsuper, rolinherit, rolconnlimit
  FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname;
SELECT 'owner', pg_get_userbyid(c.relowner), c.relkind, count(*)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relkind IN ('r','p','v','m','S') GROUP BY 2,3 ORDER BY 2,3;
SELECT 'sessions', coalesce(usename,'-'), (client_addr IS NULL) AS via_socket, count(*)
  FROM pg_stat_activity WHERE backend_type = 'client backend' GROUP BY 2,3 ORDER BY 2,3;
SELECT 'public_table_grants', count(*) FROM information_schema.role_table_grants WHERE grantee = 'PUBLIC' AND table_schema = 'public';
SELECT 'public_schema_create', has_schema_privilege('public', 'public', 'CREATE');
SELECT 'public_db_connect', has_database_privilege('public', current_database(), 'CONNECT');
SELECT 'default_acl', pg_get_userbyid(defaclrole), defaclobjtype, defaclacl::text FROM pg_default_acl ORDER BY 2,3;
SELECT 'locks_waiting', count(*) FROM pg_locks WHERE NOT granted;
ROLLBACK;
