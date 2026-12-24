-- Legacy application role. It is created WITHOUT login and WITHOUT a password: no credential is
-- stored in this repository. Services connect with the least-privilege roles from ops/db-roles
-- (map_tour_api, map_tour_chatbot_ro, map_tour_migrator), whose passwords are generated on the host
-- by ops/db-roles/db-role-cutover.sh and never committed.
--
-- Kept only so that scripts written for older installations still find the role name.
-- Never re-enable it with ALTER ROLE ... LOGIN.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'lang_uoc_le_readwrite') THEN
    CREATE ROLE lang_uoc_le_readwrite NOLOGIN;
  END IF;
END
$$;
