ALTER TABLE traffic_hourly ADD COLUMN share_uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN share_downloaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN frp_uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN frp_downloaded_bytes INTEGER NOT NULL DEFAULT 0;
