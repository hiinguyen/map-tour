-- map-tour — verify the least-privilege role model. Read-only; raises an exception on the first failure.
\set ON_ERROR_STOP on
BEGIN TRANSACTION READ ONLY;
DO $$
DECLARE
  n int;
  chatbot_tables text[] := ARRAY['villages','sites','heritage_buildings','heritage_building_technical_details',
    'intangible_heritage_items','craft_products','decorative_art_items','history_stories','media'];
  t text;
BEGIN
  -- roles exist with the expected attributes
  SELECT count(*) INTO n FROM pg_roles WHERE rolname IN ('map_tour_owner','map_tour_migrator','map_tour_api','map_tour_chatbot_ro');
  IF n <> 4 THEN RAISE EXCEPTION 'FAIL roles: expected 4, found %', n; END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname IN ('map_tour_owner','map_tour_migrator','map_tour_api','map_tour_chatbot_ro')
             AND (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)) THEN
    RAISE EXCEPTION 'FAIL attributes: a new role has an admin attribute'; END IF;
  IF (SELECT rolcanlogin FROM pg_roles WHERE rolname = 'map_tour_owner') THEN RAISE EXCEPTION 'FAIL owner can log in'; END IF;
  -- no inherited admin rights
  IF EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member JOIN pg_roles g ON g.oid = m.roleid
             WHERE r.rolname IN ('map_tour_api','map_tour_chatbot_ro')) THEN
    RAISE EXCEPTION 'FAIL membership: api/chatbot must not be members of any role'; END IF;
  -- ownership
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind IN ('r','p','S') AND pg_get_userbyid(c.relowner) <> 'map_tour_owner';
  IF n > 0 THEN RAISE EXCEPTION 'FAIL ownership: % public tables/sequences not owned by map_tour_owner', n; END IF;
  -- PUBLIC
  IF has_schema_privilege('public', 'public', 'CREATE') THEN RAISE EXCEPTION 'FAIL PUBLIC has CREATE on schema public'; END IF;
  IF has_database_privilege('public', current_database(), 'CONNECT') THEN RAISE EXCEPTION 'FAIL PUBLIC can CONNECT'; END IF;
  SELECT count(*) INTO n FROM information_schema.role_table_grants WHERE grantee = 'PUBLIC' AND table_schema = 'public';
  IF n > 0 THEN RAISE EXCEPTION 'FAIL PUBLIC has % table grants', n; END IF;
  -- api: DML on every table, no DDL, no TRUNCATE, append-only audit, read-only ledger
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind IN ('r','p') AND c.relname NOT IN ('iam_audit_events','schema_migrations')
     AND NOT has_table_privilege('map_tour_api', c.oid, 'SELECT,INSERT,UPDATE,DELETE');
  IF n > 0 THEN RAISE EXCEPTION 'FAIL api lacks DML on % tables', n; END IF;
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind IN ('r','p') AND has_table_privilege('map_tour_api', c.oid, 'TRUNCATE,REFERENCES,TRIGGER');
  IF n > 0 THEN RAISE EXCEPTION 'FAIL api has TRUNCATE/REFERENCES/TRIGGER on % tables', n; END IF;
  IF has_schema_privilege('map_tour_api', 'public', 'CREATE') THEN RAISE EXCEPTION 'FAIL api can CREATE in public'; END IF;
  IF has_table_privilege('map_tour_api', 'iam_audit_events', 'UPDATE') OR has_table_privilege('map_tour_api', 'iam_audit_events', 'DELETE')
    THEN RAISE EXCEPTION 'FAIL api can modify iam_audit_events'; END IF;
  IF has_table_privilege('map_tour_api', 'schema_migrations', 'INSERT') OR has_table_privilege('map_tour_api', 'schema_migrations', 'UPDATE')
     OR has_table_privilege('map_tour_api', 'schema_migrations', 'DELETE') THEN RAISE EXCEPTION 'FAIL api can write schema_migrations'; END IF;
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind = 'S'
     AND NOT CASE WHEN c.relkind = 'S' THEN has_sequence_privilege('map_tour_api', c.oid, 'USAGE') ELSE true END;
  IF n > 0 THEN RAISE EXCEPTION 'FAIL api lacks USAGE on % sequences', n; END IF;
  -- chatbot: exactly the 9 content tables, read-only at the server
  FOREACH t IN ARRAY chatbot_tables LOOP
    IF NOT has_table_privilege('map_tour_chatbot_ro', format('public.%I', t), 'SELECT') THEN RAISE EXCEPTION 'FAIL chatbot cannot read %', t; END IF;
  END LOOP;
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind IN ('r','p','v','m') AND c.relname <> ALL (chatbot_tables)
     AND has_table_privilege('map_tour_chatbot_ro', c.oid, 'SELECT');
  IF n > 0 THEN RAISE EXCEPTION 'FAIL chatbot can read % non-content tables', n; END IF;
  SELECT count(*) INTO n FROM pg_class c JOIN pg_namespace s ON s.oid = c.relnamespace
   WHERE s.nspname = 'public' AND c.relkind IN ('r','p') AND has_table_privilege('map_tour_chatbot_ro', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE');
  IF n > 0 THEN RAISE EXCEPTION 'FAIL chatbot can write % tables', n; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_db_role_setting d JOIN pg_roles r ON r.oid = d.setrole
                 WHERE r.rolname = 'map_tour_chatbot_ro' AND 'default_transaction_read_only=on' = ANY (d.setconfig)) THEN
    RAISE EXCEPTION 'FAIL chatbot default_transaction_read_only is not set server-side'; END IF;
  -- default privileges for future tables created by the owner
  IF NOT EXISTS (SELECT 1 FROM pg_default_acl d WHERE pg_get_userbyid(d.defaclrole) = 'map_tour_owner' AND d.defaclobjtype = 'r'
                 AND d.defaclacl::text LIKE '%map_tour_api=arwd/%') THEN RAISE EXCEPTION 'FAIL default privileges for api'; END IF;
  IF EXISTS (SELECT 1 FROM pg_default_acl d WHERE d.defaclacl::text LIKE '%map_tour_chatbot_ro=%') THEN
    RAISE EXCEPTION 'FAIL chatbot must not receive default privileges'; END IF;
  RAISE NOTICE 'VERIFY PASS: least-privilege role model is intact';
END $$;
ROLLBACK;
