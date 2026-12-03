ALTER TABLE security_policy_counts ADD COLUMN baseline INTEGER NOT NULL DEFAULT 0;
UPDATE security_policy_counts SET baseline = count;
