CREATE TABLE IF NOT EXISTS editor_drafts (
  node_id TEXT PRIMARY KEY,
  source_version TEXT NOT NULL,
  recipe TEXT NOT NULL CHECK (length(CAST(recipe AS BLOB)) <= 131072)
) STRICT;
