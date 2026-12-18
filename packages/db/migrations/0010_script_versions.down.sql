DROP TRIGGER IF EXISTS script_units_immutable ON script_units;
DROP FUNCTION IF EXISTS protect_script_unit();
DROP TRIGGER IF EXISTS script_versions_content_immutable ON script_versions;
DROP FUNCTION IF EXISTS protect_script_version_content();
DROP TABLE IF EXISTS script_units;
DROP TABLE IF EXISTS script_versions;
