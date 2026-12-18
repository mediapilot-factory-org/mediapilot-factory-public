DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM editorial_browser_sessions)
     OR EXISTS (SELECT 1 FROM editorial_browser_login_attempts) THEN
    RAISE EXCEPTION '0054 refuses to destroy browser authentication evidence';
  END IF;
END;
$$;
DROP TABLE editorial_browser_sessions;
DROP TABLE editorial_browser_login_attempts;
