-- map-tour — rollback of 10_apply.sql. Run as the superuser AFTER every service is switched back to the superuser
-- (db-role-cutover.sh rollback-api / rollback-chatbot). Ownership returns to the user running this file.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$
DECLARE r record;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='map_tour_owner') THEN RETURN; END IF;
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND c.relowner=(SELECT oid FROM pg_roles WHERE rolname='map_tour_owner')
             AND c.relkind IN ('r','p','v','m','S')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype IN ('a','i') AND d.classid='pg_class'::regclass AND c.relkind='S')
  LOOP
    IF r.relkind='S' THEN EXECUTE format('ALTER SEQUENCE %s OWNER TO CURRENT_USER', r.obj);
    ELSIF r.relkind IN ('v','m') THEN EXECUTE format('ALTER %s %s OWNER TO CURRENT_USER', CASE r.relkind WHEN 'v' THEN 'VIEW' ELSE 'MATERIALIZED VIEW' END, r.obj);
    ELSE EXECUTE format('ALTER TABLE %s OWNER TO CURRENT_USER', r.obj); END IF;
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname='public' AND p.proowner=(SELECT oid FROM pg_roles WHERE rolname='map_tour_owner')
  LOOP EXECUTE format('ALTER FUNCTION %s OWNER TO CURRENT_USER', r.fn); END LOOP;
END $$;
DO $$
DECLARE rl text;
BEGIN
  FOREACH rl IN ARRAY ARRAY['map_tour_api','map_tour_chatbot_ro','map_tour_migrator','map_tour_owner'] LOOP
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname=rl) THEN
      EXECUTE format('DROP OWNED BY %I', rl);   -- removes grants and default ACLs (owns nothing after the loop above)
      EXECUTE format('DROP ROLE %I', rl);
    END IF;
  END LOOP;
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO PUBLIC', current_database());
END $$;
COMMIT;
