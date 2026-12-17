-- Single-purpose verification for a configured display owner without a
-- viewer account. This migration creates no viewer, code, grant or session.
create table if not exists display_codes (
  id         bigserial primary key,
  email      text not null check (email = lower(btrim(email)) and email like '_%@_%' and char_length(email) <= 254),
  code_hash  text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  tries      int not null default 0 check (tries >= 0),
  sent_at    timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at    timestamptz
);
create index if not exists display_codes_email on display_codes (email, expires_at);
alter table display_codes enable row level security;
revoke all on display_codes from public, anon, authenticated;
revoke all on sequence display_codes_id_seq from public, anon, authenticated;
