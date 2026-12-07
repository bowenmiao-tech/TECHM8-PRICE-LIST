create table public.pos_notification_completions (
  store_slug text not null,
  notification_key text not null,
  completed_by bigint not null,
  completed_at timestamptz not null default now(),
  primary key (store_slug, notification_key)
);

alter table public.pos_notification_completions enable row level security;
revoke all on table public.pos_notification_completions from public, anon, authenticated;
grant select, insert on table public.pos_notification_completions to service_role;
