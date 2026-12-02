-- The isolated browser sandbox needs no production product-store row.
-- Preserve existing test inventory for audit but reject new cloud stocktakes.
update public.stores
set is_active = false, is_test = true, updated_at = now()
where slug = 'demo';
