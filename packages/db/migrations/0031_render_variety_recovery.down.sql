-- Never erase an operator decision, including an authorized but not yet consumed recovery.
DO $$
BEGIN
  IF EXISTS(SELECT 1 FROM render_variety_recoveries) THEN
    RAISE EXCEPTION 'Cannot roll back retained Variety recovery evidence';
  END IF;
END;
$$;
DROP TABLE render_variety_recoveries;
DROP FUNCTION guard_render_variety_recovery();
DROP FUNCTION guard_render_variety_recovery_truncate();
