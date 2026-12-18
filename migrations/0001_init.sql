CREATE TABLE IF NOT EXISTS app_secrets (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS school_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  show_logo INTEGER NOT NULL DEFAULT 1,
  show_demo_badge INTEGER NOT NULL DEFAULT 1,
  regular_schedule_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  class_id TEXT PRIMARY KEY,
  grade INTEGER NOT NULL,
  max_seat INTEGER NOT NULL,
  skip_seats_json TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS seat_tokens (
  seat_key TEXT PRIMARY KEY,
  class_id TEXT NOT NULL,
  seat_no INTEGER NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seat_tokens_class ON seat_tokens(class_id, seat_no);

CREATE TABLE IF NOT EXISTS staff_codes (
  slot_id TEXT PRIMARY KEY,
  role TEXT NOT NULL,
  scope TEXT NOT NULL,
  label TEXT NOT NULL,
  code_hash TEXT NOT NULL UNIQUE,
  updated_at_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  session_hash TEXT PRIMARY KEY,
  slot_id TEXT NOT NULL,
  role TEXT NOT NULL,
  scope TEXT NOT NULL,
  label TEXT NOT NULL,
  expires_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sessions_slot ON sessions(slot_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at_ms);

CREATE TABLE IF NOT EXISTS login_attempts (
  bucket_key TEXT PRIMARY KEY,
  fail_count INTEGER NOT NULL,
  window_start_ms INTEGER NOT NULL,
  locked_until_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS schedule_exceptions (
  id TEXT PRIMARY KEY,
  date_str TEXT NOT NULL,
  target_classes_json TEXT NOT NULL,
  dismissal_time TEXT NOT NULL,
  uniform TEXT NOT NULL,
  note TEXT NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_exceptions_date ON schedule_exceptions(date_str);

CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  target_classes_json TEXT NOT NULL,
  team_scope TEXT NOT NULL DEFAULT '',
  author_label TEXT NOT NULL,
  author_scope TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'notice',
  body_text TEXT NOT NULL DEFAULT '',
  pdf_url TEXT NOT NULL DEFAULT '',
  has_reply INTEGER NOT NULL DEFAULT 0,
  reply_mode TEXT NOT NULL DEFAULT 'none',
  options_json TEXT NOT NULL DEFAULT '[]',
  deadline_ms INTEGER NOT NULL DEFAULT 0,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_notices_archived_created ON notices(archived, created_at_ms DESC);

CREATE TABLE IF NOT EXISTS replies (
  notice_id TEXT NOT NULL,
  seat_key TEXT NOT NULL,
  class_id TEXT NOT NULL,
  seat_no INTEGER NOT NULL,
  option_index INTEGER NOT NULL,
  edit_count INTEGER NOT NULL DEFAULT 1,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (notice_id, seat_key)
);

CREATE INDEX IF NOT EXISTS idx_replies_class ON replies(class_id, notice_id);
CREATE INDEX IF NOT EXISTS idx_replies_seat ON replies(seat_key);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_label TEXT NOT NULL,
  action TEXT NOT NULL,
  detail TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at_ms DESC);
