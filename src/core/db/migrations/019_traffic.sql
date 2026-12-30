CREATE TABLE traffic_hourly (
  hour_start      INTEGER PRIMARY KEY,
  uploaded_bytes  INTEGER NOT NULL DEFAULT 0,
  downloaded_bytes INTEGER NOT NULL DEFAULT 0,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX idx_traffic_hour_start ON traffic_hourly(hour_start DESC);
