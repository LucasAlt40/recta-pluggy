-- Version of Pluggy's data (item.lastUpdatedAt) that was last imported in full. Null = import again
-- in the next check, so every connection is read once more after this update.
-- Optional column: older versions of Recta ignore it.
ALTER TABLE "connections" ADD COLUMN "ingested_version_at" TIMESTAMP(3);
