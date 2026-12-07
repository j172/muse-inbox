CREATE TABLE tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_id TEXT NOT NULL,
  to_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}',
  dedupe_key TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','claimed','done','failed')),
  not_before TEXT,
  created_at TEXT NOT NULL,
  claimed_at TEXT,
  lease_until TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  result TEXT,
  completed_at TEXT
);
CREATE UNIQUE INDEX tasks_dedupe ON tasks(from_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE INDEX tasks_claim ON tasks(to_id, status, not_before, id);
CREATE INDEX tasks_from ON tasks(from_id, status);
