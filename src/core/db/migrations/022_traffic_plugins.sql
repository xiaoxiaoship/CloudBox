ALTER TABLE traffic_hourly ADD COLUMN plugin_uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN plugin_downloaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN plugin_internal_uploaded_bytes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE traffic_hourly ADD COLUMN plugin_internal_downloaded_bytes INTEGER NOT NULL DEFAULT 0;
