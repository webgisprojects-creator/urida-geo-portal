-- Chainage tables are filtered by road_id on every road click (points, segments, patches).
-- Without these indexes each click scans the whole table (130k-330k rows per city and growing).
-- Safe to run on a live database: CONCURRENTLY does not block reads or writes, IF NOT EXISTS makes it repeatable.
-- Run as the table owner (postgres), outside a transaction:
--   sudo -u postgres psql -d nv_allnndb -f 2026-12-chainage-road-id-indexes.sql
-- Undo: DROP INDEX CONCURRENTLY <schema>.<index_name>;
CREATE INDEX CONCURRENTLY IF NOT EXISTS ayodhya_chainage_road_id_idx      ON ayodhya.ayodhya_chainage (road_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS ayodhya_seg_road_id_idx           ON ayodhya.ayodhya_seg (road_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS chainage_points_4326_road_id_idx  ON ghaziabad.chainage_points_4326 (road_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS chainage_segment_4326_road_id_idx ON ghaziabad.chainage_segment_4326 (road_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS shahjahanpur_chainage_road_id_idx ON shahjahanpur.shahjahanpur_chainage (road_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS shahjahanpur_seg_road_id_idx      ON shahjahanpur.shahjahanpur_seg (road_id);
