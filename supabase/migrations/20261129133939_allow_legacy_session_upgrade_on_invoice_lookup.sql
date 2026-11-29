-- Staff verification can upgrade legacy sessions to hashed tokens.
alter function public.find_pos_invoice_by_number(text, text, text) volatile;
