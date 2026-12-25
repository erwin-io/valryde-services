-- Reviewed one-time setup for the existing valrydedb only. Create the login
-- separately via approved secret provisioning; no credentials belong in SQL.
BEGIN;
DO $$
DECLARE
  r record;
BEGIN
  IF current_database() <> 'valrydedb' THEN
    RAISE EXCEPTION 'Wrong database for scheduler grant';
  END IF;
  SELECT * INTO r FROM pg_roles WHERE rolname='valryde_operating_plan_scheduler';
  IF NOT FOUND OR NOT r.rolcanlogin OR r.rolinherit OR r.rolsuper OR r.rolcreatedb OR
     r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR
     EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) THEN
    RAISE EXCEPTION 'Scheduler must be an isolated restricted login';
  END IF;
  IF has_schema_privilege(r.oid,'dbo','CREATE') OR has_schema_privilege(r.oid,'public','CREATE') OR
     EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
       WHERE n.nspname='dbo' AND c.relkind IN ('r','p','v','m','f')
       AND has_table_privilege(r.oid,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')) OR
     has_function_privilege(r.oid,'dbo.activate_route_operating_plan(uuid,uuid,uuid,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Scheduler login already has business privileges';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname='dbo' AND p.oid='dbo.reconcile_due_route_plans()'::regprocedure
        AND p.prosecdef AND p.proconfig @> ARRAY['search_path=pg_catalog, dbo, public, pg_temp']) THEN
    RAISE EXCEPTION 'Missing trusted due-only security-definer reconciler';
  END IF;
END $$;
GRANT CONNECT ON DATABASE valrydedb TO valryde_operating_plan_scheduler;
GRANT USAGE ON SCHEMA dbo TO valryde_operating_plan_scheduler;
GRANT EXECUTE ON FUNCTION dbo.reconcile_due_route_plans() TO valryde_operating_plan_scheduler;
COMMIT;
