-- Schaltet den Manipulationsschutz (src/lib/db-guards) fuer einen Schemaumbau in der Entwicklung aus
-- (scripts/migrate-postgres.sh). Der naechste Programmstart richtet ihn wieder ein.
DO $$
DECLARE
  t record;
BEGIN
  FOR t IN
    SELECT g.tgname, c.relname FROM pg_trigger g
      JOIN pg_class c ON c.oid = g.tgrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = current_schema() AND NOT g.tgisinternal AND g.tgname LIKE 'oig\_guard\_%'
  LOOP
    EXECUTE format('DROP TRIGGER %I ON %I', t.tgname, t.relname);
  END LOOP;
END
$$;
