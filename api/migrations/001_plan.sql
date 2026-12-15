-- Run once on databases created before the training plan existed.
ALTER TABLE users
  ADD COLUMN plan     TEXT            NULL       AFTER rev,
  ADD COLUMN plan_mt  BIGINT          NOT NULL DEFAULT 0 AFTER plan,
  ADD COLUMN plan_rev BIGINT UNSIGNED NOT NULL DEFAULT 0 AFTER plan_mt;
