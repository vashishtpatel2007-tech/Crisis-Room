create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create schema storage;
create table storage.buckets(id text primary key,name text not null,public boolean not null);
create table auth.users(id uuid primary key, email text unique, raw_app_meta_data jsonb default '{}'::jsonb, raw_user_meta_data jsonb default '{}'::jsonb);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth to anon,authenticated,service_role;
create table auth.sessions(id uuid primary key, user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default clock_timestamp());
