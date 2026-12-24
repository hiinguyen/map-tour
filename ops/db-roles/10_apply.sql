-- map-tour — least-privilege database roles (PostgreSQL 16).
-- Run as the database superuser/owner, in the application database, AFTER all migrations.
-- Verified by ops/db-roles/20_verify.sql and map-tour/server/src/test/dbRoles.int.test.ts.
-- Roles are created WITHOUT passwords; the operator sets them later via \password (never in this file).
-- Idempotent: safe to re-run.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL lock_timeout = '5s';
DO $$ BEGIN
  IF NOT (SELECT rolsuper FROM pg_roles WHERE rolname = current_user) THEN RAISE EXCEPTION 'run as a superuser'; END IF;
  IF to_regclass('public.schema_migrations') IS NULL THEN RAISE EXCEPTION 'schema_migrations missing: apply migrations first'; END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='map_tour_owner')    THEN CREATE ROLE map_tour_owner    NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='map_tour_migrator') THEN CREATE ROLE map_tour_migrator LOGIN PASSWORD NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='map_tour_api')      THEN CREATE ROLE map_tour_api      LOGIN PASSWORD NULL; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='map_tour_chatbot_ro') THEN CREATE ROLE map_tour_chatbot_ro LOGIN PASSWORD NULL; END IF;
END $$;

ALTER ROLE map_tour_owner      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOLOGIN;
ALTER ROLE map_tour_migrator   NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT 2;
ALTER ROLE map_tour_api        NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 40;
ALTER ROLE map_tour_chatbot_ro NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 10;

-- Migrator acts as the owner; objects it creates are owned by map_tour_owner.
GRANT map_tour_owner TO map_tour_migrator;
ALTER ROLE map_tour_migrator SET role = 'map_tour_owner';
ALTER ROLE map_tour_chatbot_ro SET default_transaction_read_only = on;
ALTER ROLE map_tour_api SET search_path = public;
ALTER ROLE map_tour_chatbot_ro SET search_path = public;

-- Database level
DO $$ BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT, TEMPORARY ON DATABASE %I TO map_tour_owner, map_tour_migrator, map_tour_api', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO map_tour_chatbot_ro', current_database());
END $$;

-- Schema level
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE, CREATE ON SCHEMA public TO map_tour_owner;
GRANT USAGE ON SCHEMA public TO map_tour_api, map_tour_chatbot_ro;

-- Ownership: tables, sequences, views, functions in schema public (not extension members) -> map_tour_owner.
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT c.oid::regclass AS obj, c.relkind FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
           WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','S')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype='e')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=c.oid AND d.deptype IN ('a','i') AND d.classid='pg_class'::regclass AND c.relkind='S')
  LOOP
    IF r.relkind='S' THEN EXECUTE format('ALTER SEQUENCE %s OWNER TO map_tour_owner', r.obj);
    ELSIF r.relkind IN ('v','m') THEN EXECUTE format('ALTER %s %s OWNER TO map_tour_owner', CASE r.relkind WHEN 'v' THEN 'VIEW' ELSE 'MATERIALIZED VIEW' END, r.obj);
    ELSE EXECUTE format('ALTER TABLE %s OWNER TO map_tour_owner', r.obj); END IF;
  END LOOP;
  FOR r IN SELECT p.oid::regprocedure AS fn FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
           WHERE n.nspname='public' AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')
  LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO map_tour_owner', r.fn);
  END LOOP;
END $$;

-- API runtime: DML only, no TRUNCATE/REFERENCES/TRIGGER, no DDL.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO map_tour_api;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO map_tour_api;
-- Append-only / operator-only tables
REVOKE UPDATE, DELETE ON iam_audit_events FROM map_tour_api;
REVOKE INSERT, UPDATE, DELETE ON schema_migrations FROM map_tour_api;

-- Chatbot: read-only on the 9 public-content tables its SQL uses.
GRANT SELECT ON villages, sites, heritage_buildings, heritage_building_technical_details,
  intangible_heritage_items, craft_products, decorative_art_items, history_stories, media TO map_tour_chatbot_ro;

-- Future objects created by the migrator (= owner): same grants for the API. Chatbot gets nothing by default.
ALTER DEFAULT PRIVILEGES FOR ROLE map_tour_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO map_tour_api;
ALTER DEFAULT PRIVILEGES FOR ROLE map_tour_owner IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO map_tour_api;
ALTER DEFAULT PRIVILEGES FOR ROLE map_tour_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE map_tour_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO map_tour_api;

COMMIT;
-- Out of scope here (separate, reviewed steps): legacy roles, password rotation, switching services (db-role-cutover.sh).
