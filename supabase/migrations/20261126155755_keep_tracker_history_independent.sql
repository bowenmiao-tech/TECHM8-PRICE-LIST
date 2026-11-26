-- Reset markers are historical IDs. Store deletion cascades into weekly count
-- submissions, so recording their deletion must not reference the removed store.
alter table public.pos_tracker_resets
  drop constraint pos_tracker_resets_store_id_fkey;
