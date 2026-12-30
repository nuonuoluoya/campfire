-- 在选定的 MySQL 或 MariaDB 数据库执行一次。两张表使用独立的名称，若同名表已存在请先确认定义。
CREATE TABLE journey_saves (
  owner_key CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  game_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  step_no INT UNSIGNED NOT NULL,
  checked_count INT UNSIGNED NOT NULL,
  total_count INT UNSIGNED NOT NULL,
  updated_ms BIGINT UNSIGNED NOT NULL,
  rev INT UNSIGNED NOT NULL,
  payload MEDIUMTEXT NOT NULL,
  PRIMARY KEY (owner_key, game_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE journey_sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  owner_key CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expires_ms BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (token_hash),
  INDEX journey_expiry (expires_ms)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
