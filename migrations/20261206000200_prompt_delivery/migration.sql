ALTER TABLE prompt_submissions ADD COLUMN delivery_status TEXT NOT NULL DEFAULT 'sent'
  CHECK (delivery_status IN ('pending', 'sending', 'sent', 'failed', 'review'));
ALTER TABLE prompt_submissions ADD COLUMN delivery_updated_at TEXT NOT NULL DEFAULT '';

CREATE INDEX prompt_submissions_delivery_idx
  ON prompt_submissions (delivery_status, delivery_updated_at);
