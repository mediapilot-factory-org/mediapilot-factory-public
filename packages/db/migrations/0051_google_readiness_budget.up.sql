-- Operational, global Scheduler readiness authority; not a business/provider run.
CREATE TABLE google_readiness_state (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  probe_id uuid,
  probe_started_at timestamptz,
  probe_fingerprint text,
  next_probe_after timestamptz,
  last_success_at timestamptz,
  success_fingerprint text,
  CHECK ((probe_id IS NULL) = (probe_started_at IS NULL)),
  CHECK ((probe_id IS NULL) = (probe_fingerprint IS NULL)),
  CHECK (probe_fingerprint IS NULL OR probe_fingerprint ~ '^[a-f0-9]{64}$'),
  CHECK ((last_success_at IS NULL) = (success_fingerprint IS NULL)),
  CHECK (success_fingerprint IS NULL OR success_fingerprint ~ '^[a-f0-9]{64}$')
);
INSERT INTO google_readiness_state(singleton) VALUES (true);

CREATE TABLE google_readiness_attempts (
  id uuid PRIMARY KEY,
  probe_id uuid NOT NULL,
  operation text NOT NULL CHECK (operation IN ('TOKEN','VOICES')),
  reserved_at timestamptz NOT NULL,
  outcome text NOT NULL DEFAULT 'RESERVED' CHECK (outcome IN ('RESERVED','HTTP_RESPONSE','UNKNOWN')),
  http_status integer,
  CHECK ((outcome='HTTP_RESPONSE' AND http_status IS NOT NULL AND http_status BETWEEN 100 AND 599)
      OR (outcome IN ('RESERVED','UNKNOWN') AND http_status IS NULL))
);
CREATE INDEX google_readiness_attempts_window_idx
  ON google_readiness_attempts (reserved_at, operation);
