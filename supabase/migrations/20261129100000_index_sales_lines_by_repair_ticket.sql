-- Every repair card payload looks up its invoices by repair_ticket_id. Only
-- base (no job) lines were indexed, so each card scanned every sales line;
-- the 500-card Repair Board load took ~8 s and single-card loads seconds.
create index if not exists pos_sales_order_lines_repair_ticket_idx
  on public.pos_sales_order_lines (repair_ticket_id, sales_order_id)
  where repair_ticket_id is not null;
