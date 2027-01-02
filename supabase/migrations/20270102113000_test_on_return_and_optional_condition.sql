-- 1. New intakes may choose testable = 'later': the customer keeps the device and
--    the function test is recorded at the handover (Receive device).
-- 2. Condition notes at a handover are optional; the photos already show it.
-- Each edit patches the live definition and stops if the expected text has moved.
do $migration$
declare
  edit record;
  definition text;
begin
  for edit in select * from (values
    ('public.enforce_complete_new_pos_repair_ticket()',
      $a$elsif testable_value = 'yes' then$a$,
      $b$elsif testable_value = 'later' then
    null;
  elsif testable_value = 'yes' then$b$),
    ('public.pos_repair_intake_is_complete(text,text,text,text,text,jsonb)',
      $a$(ticket_intake->>'testable' = 'no' and$a$,
      $b$ticket_intake->>'testable' = 'later'
      or (ticket_intake->>'testable' = 'no' and$b$),
    ('public.receive_pos_repair_device(text,jsonb)',
      $a$  if btrim(coalesce(snapshot_value->>'condition_notes',''))='' then raise exception 'Record the device condition at handover'; end if;
$a$,
      '')
  ) edits(signature, old_text, new_text) loop
    definition := pg_get_functiondef(edit.signature::regprocedure);
    if (length(definition) - length(replace(definition, edit.old_text, ''))) <> length(edit.old_text) then
      raise exception 'Unexpected definition of %', edit.signature;
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end;
$migration$;
