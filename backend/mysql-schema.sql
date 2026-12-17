-- InnoDB serializes snapshot updates on this single row, including backup/restore.
CREATE TABLE IF NOT EXISTS ward_lock (
  id TINYINT PRIMARY KEY
) ENGINE=InnoDB;
INSERT IGNORE INTO ward_lock VALUES (1);

CREATE TABLE IF NOT EXISTS app_state (
  `key` VARCHAR(191) PRIMARY KEY,
  value LONGTEXT NOT NULL
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_meta LIKE app_state;
CREATE TABLE IF NOT EXISTS app_users (
  id VARCHAR(191) PRIMARY KEY,
  name VARCHAR(255) NOT NULL,
  dept_id VARCHAR(191) NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('admin','staff')),
  active TINYINT NOT NULL CHECK (active IN (0,1))
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_credentials (
  user_id VARCHAR(191) PRIMARY KEY,
  salt VARBINARY(128) NOT NULL,
  password_hash VARBINARY(256) NOT NULL,
  FOREIGN KEY (user_id) REFERENCES app_users(id)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id VARCHAR(191) NOT NULL,
  expires_at BIGINT NOT NULL,
  INDEX app_sessions_expiry(expires_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_audit (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  actor_id VARCHAR(191) NOT NULL,
  actor_name VARCHAR(255) NOT NULL,
  action VARCHAR(191) NOT NULL,
  entity_type VARCHAR(191) NOT NULL,
  entity_id TEXT NOT NULL,
  at VARCHAR(40) NOT NULL,
  reason TEXT NOT NULL,
  before_json LONGTEXT,
  after_json LONGTEXT
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS app_late_grants (
  id VARCHAR(191) PRIMARY KEY,
  task_id VARCHAR(512) NOT NULL,
  dept_id VARCHAR(191) NOT NULL,
  authorized_by VARCHAR(191) NOT NULL,
  authorized_at VARCHAR(40) NOT NULL,
  expires_at VARCHAR(40) NOT NULL,
  reason TEXT NOT NULL,
  used_at VARCHAR(40),
  record_id VARCHAR(191),
  INDEX app_late_grants_task(task_id, expires_at)
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS attachments (
  id VARCHAR(191) PRIMARY KEY,
  owner_id VARCHAR(255) NOT NULL,
  owner_dept_id VARCHAR(191) NOT NULL,
  name TEXT NOT NULL,
  type VARCHAR(255) NOT NULL,
  size BIGINT NOT NULL CHECK (size>0),
  duration DOUBLE,
  file_name VARCHAR(255) NOT NULL UNIQUE
) ENGINE=InnoDB;
CREATE TABLE IF NOT EXISTS upload_receipts (
  upload_id VARCHAR(191) PRIMARY KEY,
  attachment_id VARCHAR(191) NOT NULL,
  metadata_json LONGTEXT NOT NULL
) ENGINE=InnoDB;
