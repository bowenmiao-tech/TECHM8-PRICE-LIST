create table public.pos_notification_reads (
  store_slug text not null,
  staff_id bigint not null,
  notification_key text not null,
  read_at timestamptz not null default now(),
  primary key (store_slug, staff_id, notification_key)
);

alter table public.pos_notification_reads enable row level security;
revoke all on table public.pos_notification_reads from public, anon, authenticated;
grant select, insert on table public.pos_notification_reads to service_role;
