CREATE TABLE IF NOT EXISTS privacy_receipts (
  version_id TEXT PRIMARY KEY NOT NULL,
  target_id TEXT NOT NULL,
  batch_id TEXT NOT NULL,
  output_digest TEXT NOT NULL CHECK (length(output_digest) = 64),
  policy_digest TEXT NOT NULL CHECK (length(policy_digest) = 64),
  receipt BLOB NOT NULL CHECK (length(receipt) BETWEEN 1 AND 16384)
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_redaction_plans (
  target_id TEXT NOT NULL,
  source_version_id TEXT NOT NULL,
  plan BLOB NOT NULL CHECK (length(plan) BETWEEN 1 AND 32768),
  PRIMARY KEY (target_id, source_version_id)
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_redaction_pdf_pages (
  target_id TEXT NOT NULL,
  source_version_id TEXT NOT NULL,
  page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 128),
  plan BLOB NOT NULL CHECK (length(plan) BETWEEN 1 AND 32768),
  PRIMARY KEY (target_id, source_version_id, page)
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_redaction_outdated_pages (
  target_id TEXT NOT NULL,
  source_version_id TEXT NOT NULL,
  page INTEGER NOT NULL CHECK (page BETWEEN 1 AND 128),
  review_epoch TEXT NOT NULL CHECK (length(review_epoch) = 36),
  PRIMARY KEY (target_id, source_version_id, page)
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_redaction_draft_settings (
  target_id TEXT PRIMARY KEY NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_redaction_drafts (
  target_id TEXT NOT NULL,
  source_version_id TEXT NOT NULL,
  page INTEGER NOT NULL CHECK (page BETWEEN 0 AND 128),
  binding TEXT NOT NULL CHECK (length(binding) = 64),
  history BLOB NOT NULL CHECK (length(history) BETWEEN 1 AND 393216),
  PRIMARY KEY (target_id, source_version_id, page)
) STRICT;

CREATE TABLE IF NOT EXISTS privacy_semantic_approvals (
  target_id TEXT PRIMARY KEY NOT NULL,
  plan BLOB NOT NULL CHECK (length(plan) BETWEEN 1 AND 32768)
) STRICT;
