-- Setbook database schema. Works on MySQL 5.7+, MySQL 8 and MariaDB 10.4+.
-- Create an empty database first (for example `setbook`, utf8mb4), then run this file in it.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS gyms (
  id          INT UNSIGNED NOT NULL AUTO_INCREMENT,
  name        VARCHAR(80)  NOT NULL,
  city        VARCHAR(80)  NOT NULL DEFAULT '',
  created_by  INT UNSIGNED NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_gym_name_city (name, city)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED NOT NULL AUTO_INCREMENT,
  email         VARCHAR(190) NOT NULL,
  pass_hash     VARCHAR(255) NOT NULL,
  username      VARCHAR(20)  NOT NULL,
  display_name  VARCHAR(60)  NOT NULL,
  unit          VARCHAR(2)   NOT NULL DEFAULT 'kg',
  unit_mt       BIGINT       NOT NULL DEFAULT 0,
  share         TINYINT(1)   NOT NULL DEFAULT 1,
  gym_id        INT UNSIGNED NULL,
  rev           BIGINT UNSIGNED NOT NULL DEFAULT 0,  -- per-user change counter, the sync cursor
  plan          TEXT         NULL,                   -- JSON training plan: {days: [{id, name, items: [{ex, name, sets}]}]}
  plan_mt       BIGINT       NOT NULL DEFAULT 0,
  plan_rev      BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_email (email),
  UNIQUE KEY uq_users_username (username),
  KEY ix_users_gym (gym_id),
  CONSTRAINT fk_users_gym FOREIGN KEY (gym_id) REFERENCES gyms (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Every owned table is keyed by (user_id, client id), so a write can only ever reach the caller's own rows.
CREATE TABLE IF NOT EXISTS sessions (
  user_id    INT UNSIGNED NOT NULL,
  cid        VARCHAR(40)  NOT NULL,
  ex         VARCHAR(100) NOT NULL,
  ex_name    VARCHAR(120) NOT NULL DEFAULT '',
  date       DATE         NOT NULL,
  sets       TEXT         NOT NULL,             -- JSON array of {w (kg), r}
  rir        TINYINT      NULL,
  note       VARCHAR(1000) NOT NULL DEFAULT '',  -- private: only ever returned to the owner
  t          BIGINT       NOT NULL,              -- client time the session was logged (ms)
  top_kg     DECIMAL(8,2) NOT NULL DEFAULT 0,    -- computed on the server from sets
  best_e1rm  DECIMAL(8,2) NOT NULL DEFAULT 0,    -- computed on the server from sets
  deleted    TINYINT(1)   NOT NULL DEFAULT 0,
  mt         BIGINT       NOT NULL,              -- client time of the last change, for last-write-wins
  rev        BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, cid),
  KEY ix_sessions_rev (user_id, rev),
  KEY ix_sessions_ex (ex, user_id, date),
  KEY ix_sessions_user_ex (user_id, ex, date),
  KEY ix_sessions_date (date, t),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS custom_exercises (
  user_id  INT UNSIGNED NOT NULL,
  cid      VARCHAR(40)  NOT NULL,
  name     VARCHAR(80)  NOT NULL DEFAULT '',
  grp      VARCHAR(20)  NOT NULL DEFAULT '',
  equip    VARCHAR(20)  NOT NULL DEFAULT '',
  kind     CHAR(1)      NOT NULL DEFAULT 'c',
  deleted  TINYINT(1)   NOT NULL DEFAULT 0,
  mt       BIGINT       NOT NULL,
  rev      BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, cid),
  KEY ix_custom_rev (user_id, rev),
  CONSTRAINT fk_custom_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS exercise_prefs (
  user_id   INT UNSIGNED NOT NULL,
  ex        VARCHAR(100) NOT NULL,
  lo        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  hi        TINYINT UNSIGNED NOT NULL DEFAULT 0,
  inc       DECIMAL(6,2) NOT NULL DEFAULT 0,
  inc_unit  VARCHAR(2)   NOT NULL DEFAULT 'kg',
  deleted   TINYINT(1)   NOT NULL DEFAULT 0,
  mt        BIGINT       NOT NULL,
  rev       BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (user_id, ex),
  KEY ix_prefs_rev (user_id, rev),
  CONSTRAINT fk_prefs_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS follows (
  follower_id  INT UNSIGNED NOT NULL,
  followee_id  INT UNSIGNED NOT NULL,
  created_at   DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (follower_id, followee_id),
  KEY ix_follows_followee (followee_id),
  CONSTRAINT fk_follows_follower FOREIGN KEY (follower_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_follows_followee FOREIGN KEY (followee_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Sign-in and sign-up attempts, for rate limiting. Rows older than a day are pruned by the API.
CREATE TABLE IF NOT EXISTS auth_attempts (
  id     BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  kind   VARCHAR(10)  NOT NULL,      -- 'login' or 'register'
  ip     VARCHAR(45)  NOT NULL,
  email  VARCHAR(190) NOT NULL DEFAULT '',
  ok     TINYINT(1)   NOT NULL DEFAULT 0,
  at     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY ix_attempts_ip (kind, ip, at),
  KEY ix_attempts_email (kind, email, at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
