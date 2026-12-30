ALTER TABLE traffic_hourly ADD COLUMN internal_uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN internal_downloaded_bytes INTEGER NOT NULL DEFAULT 0;
