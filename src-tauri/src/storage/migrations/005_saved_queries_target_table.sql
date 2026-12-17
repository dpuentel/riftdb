-- Persist optional target table/collection on saved queries.
ALTER TABLE saved_queries ADD COLUMN target_table TEXT;
