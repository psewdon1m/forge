CREATE TABLE IF NOT EXISTS analyses (
  sequence INTEGER PRIMARY KEY,
  operation_id TEXT NOT NULL UNIQUE,
  target_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  project_revision INTEGER NOT NULL REFERENCES revisions(revision),
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  summary BLOB NOT NULL,
  result BLOB NOT NULL,
  result_digest TEXT NOT NULL CHECK (length(result_digest) = 64)
) STRICT;

CREATE INDEX IF NOT EXISTS analyses_target_history ON analyses(target_id, kind, sequence DESC);

CREATE TABLE IF NOT EXISTS metadata_deep_cache (
  sequence INTEGER PRIMARY KEY,
  cache_key TEXT NOT NULL UNIQUE CHECK (length(cache_key) = 64),
  result BLOB NOT NULL CHECK (length(result) <= 4195328)
) STRICT;

CREATE TABLE IF NOT EXISTS metadata_reports (
  target_id TEXT NOT NULL,
  result_id TEXT NOT NULL REFERENCES analyses(operation_id) ON DELETE CASCADE,
  version_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('deep', 'forensic', 'intelligence')),
  report BLOB NOT NULL CHECK (length(report) <= 8388608),
  PRIMARY KEY (target_id, result_id, version_id, kind)
) STRICT;
