ALTER TABLE saved_queries ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_saved_queries_workspace_order
    ON saved_queries (workspace_id, sort_order, title);
