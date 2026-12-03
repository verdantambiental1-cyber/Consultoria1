PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS vc_users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  platform_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS vc_companies (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  data TEXT NOT NULL DEFAULT '{}',
  sender TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS vc_members (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'company_admin',
  unit_ids TEXT NOT NULL DEFAULT '[]',
  modules TEXT NOT NULL DEFAULT '[]',
  enabled INTEGER NOT NULL DEFAULT 1,
  UNIQUE(company_id, email)
);

CREATE TABLE IF NOT EXISTS vc_records (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Aberta',
  unit_id TEXT,
  responsible TEXT NOT NULL DEFAULT '',
  due_date TEXT,
  parent_id TEXT,
  document_id TEXT,
  data TEXT NOT NULL DEFAULT '{}',
  archived INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS vc_records_company_kind_due ON vc_records(company_id, kind, due_date);

CREATE TABLE IF NOT EXISTS vc_links (
  id TEXT PRIMARY KEY,
  from_id TEXT NOT NULL REFERENCES vc_records(id) ON DELETE CASCADE,
  to_id TEXT NOT NULL REFERENCES vc_records(id) ON DELETE CASCADE,
  UNIQUE(from_id, to_id)
);

CREATE TABLE IF NOT EXISTS vc_activity (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  actor TEXT NOT NULL,
  action TEXT NOT NULL,
  entity TEXT NOT NULL,
  unit_id TEXT,
  module TEXT NOT NULL DEFAULT 'settings',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS vc_activity_company ON vc_activity(company_id, created_at);

CREATE TABLE IF NOT EXISTS vc_documents (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  unit_id TEXT,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  number TEXT NOT NULL DEFAULT '',
  responsible TEXT NOT NULL DEFAULT '',
  issued_at TEXT,
  expires_at TEXT,
  notes TEXT NOT NULL DEFAULT '',
  filename TEXT NOT NULL,
  object_path TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  previous_id TEXT,
  status TEXT NOT NULL DEFAULT 'Aguardando análise',
  error TEXT,
  analysis TEXT,
  analysis_version INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS vc_alerts (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  offsets TEXT NOT NULL DEFAULT '[]',
  recipients TEXT NOT NULL DEFAULT '[]',
  cc TEXT NOT NULL DEFAULT '[]',
  frequency TEXT NOT NULL DEFAULT 'once',
  responsible TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(company_id, target_type, target_id)
);
CREATE TABLE IF NOT EXISTS vc_notifications (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  alert_id TEXT NOT NULL,
  unit_id TEXT,
  target_title TEXT NOT NULL,
  recipient TEXT NOT NULL,
  cc TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'queued',
  provider_id TEXT,
  error TEXT,
  sent_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS vc_notification_attempts (
  id TEXT PRIMARY KEY,
  notification_id TEXT NOT NULL REFERENCES vc_notifications(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL,
  recipient TEXT NOT NULL,
  cc TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'sending',
  provider_id TEXT,
  error TEXT,
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT,
  UNIQUE(notification_id, attempt_number)
);
CREATE TABLE IF NOT EXISTS vc_chats (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES vc_companies(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS vc_worker_state (key TEXT PRIMARY KEY, last_run TEXT);
