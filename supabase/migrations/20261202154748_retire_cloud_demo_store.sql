-- DEMO now runs in an opaque-origin browser sandbox, not in production SQL.
-- Keep historical test rows for audit; deny further cloud POS store access.
update public.store_locations
set active = false, is_test = true, updated_at = now()
where store_code = 'demo';
