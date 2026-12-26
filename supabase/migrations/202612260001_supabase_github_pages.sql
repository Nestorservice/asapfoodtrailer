-- ═══════════════════════════════════════════════════════════════════
-- ASAP Food Trucks — migration vers GitHub Pages + Supabase
-- Non destructive : conserve toutes les données existantes.
-- Exécutée sur le projet Supabase gvgojrvsvukjbwfwdtck.
-- ═══════════════════════════════════════════════════════════════════

create extension if not exists pgcrypto;

-- ───────────────────────────────────────────────────────────────────
-- 1. Évolution du schéma existant (colonnes ajoutées uniquement)
-- ───────────────────────────────────────────────────────────────────

-- Leads : statut, intérêt, date de création, IP (anti-spam), notification
alter table public.leads add column if not exists status text not null default 'new';
alter table public.leads add column if not exists interest text not null default '';
alter table public.leads add column if not exists ip text not null default '';
alter table public.leads add column if not exists notified boolean not null default false;
alter table public.leads add column if not exists created_at timestamptz;
update public.leads set created_at = coalesce(date, now()) where created_at is null;
alter table public.leads alter column created_at set default now();
alter table public.leads alter column created_at set not null;
create index if not exists idx_leads_created_at on public.leads (created_at desc);
create index if not exists idx_leads_ip_date on public.leads (ip, date desc);

-- Chat sessions : suivi de lecture et activité
alter table public.chat_sessions add column if not exists admin_last_read_at timestamptz;
alter table public.chat_sessions add column if not exists visitor_last_read_at timestamptz;
alter table public.chat_sessions add column if not exists last_message_at timestamptz;
alter table public.chat_sessions add column if not exists updated_at timestamptz not null default now();

-- Témoignages : champs texte du formulaire admin (en plus de title/description)
alter table public.testimonials add column if not exists name text not null default '';
alter table public.testimonials add column if not exists role text not null default '';
alter table public.testimonials add column if not exists text text not null default '';
alter table public.testimonials add column if not exists rating integer not null default 5;

-- ───────────────────────────────────────────────────────────────────
-- 2. Nouvelles tables : admins, chat_messages, chat_reactions
-- ───────────────────────────────────────────────────────────────────

create table if not exists public.admins (
    user_id uuid primary key references auth.users(id) on delete cascade,
    email text not null default '',
    created_at timestamptz not null default now()
);

create table if not exists public.chat_messages (
    id uuid primary key default gen_random_uuid(),
    session_id text not null references public.chat_sessions(id) on delete cascade,
    sender text not null check (sender in ('visitor', 'admin')),
    sender_name text not null default '',
    body text not null default '',
    attachments jsonb not null default '[]'::jsonb,
    quoted_message_id uuid references public.chat_messages(id) on delete set null,
    read_by_admin boolean not null default false,
    read_by_visitor boolean not null default false,
    notified boolean not null default false,
    deleted_at timestamptz,
    created_at timestamptz not null default now()
);
create index if not exists idx_chat_messages_session_created
    on public.chat_messages (session_id, created_at);
create index if not exists idx_chat_messages_unread
    on public.chat_messages (sender, read_by_admin) where deleted_at is null;

create table if not exists public.chat_reactions (
    id uuid primary key default gen_random_uuid(),
    message_id uuid not null references public.chat_messages(id) on delete cascade,
    reactor_id text not null,
    emoji text not null,
    created_at timestamptz not null default now(),
    unique (message_id, reactor_id, emoji)
);
create index if not exists idx_chat_reactions_message on public.chat_reactions (message_id);

-- ───────────────────────────────────────────────────────────────────
-- 3. Fonctions utilitaires (security definer, search_path verrouillé)
-- ───────────────────────────────────────────────────────────────────

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
    select exists (
        select 1 from public.admins a where a.user_id = auth.uid()
    );
$$;

create or replace function public.is_visitor_session(p_session text)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
    select exists (
        select 1 from public.chat_sessions s
        where s.id = p_session and s.visitor_id = auth.uid()::text
    );
$$;

create or replace function public.is_visitor_message(p_message uuid)
returns boolean
language sql
stable
security definer
set search_path = public, auth, pg_temp
as $$
    select exists (
        select 1
        from public.chat_messages m
        join public.chat_sessions s on s.id = m.session_id
        where m.id = p_message and s.visitor_id = auth.uid()::text
    );
$$;

revoke all on function public.is_admin() from public;
revoke all on function public.is_visitor_session(text) from public;
revoke all on function public.is_visitor_message(uuid) from public;
grant execute on function public.is_admin() to anon, authenticated;
grant execute on function public.is_visitor_session(text) to anon, authenticated;
grant execute on function public.is_visitor_message(uuid) to anon, authenticated;

-- Mise à jour automatique de l'activité de la session
create or replace function public.touch_chat_session()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
    update public.chat_sessions
       set last_message_at = new.created_at,
           updated_at = now()
     where id = new.session_id;
    return new;
end;
$$;

drop trigger if exists trg_chat_messages_touch_session on public.chat_messages;
create trigger trg_chat_messages_touch_session
    after insert on public.chat_messages
    for each row execute function public.touch_chat_session();

-- ───────────────────────────────────────────────────────────────────
-- 4. RPC publiques (remplacent les endpoints FastAPI)
-- ───────────────────────────────────────────────────────────────────

-- Incrément du compteur de vues (page détail statique)
create or replace function public.increment_truck_views(p_truck_id text)
returns void
language sql
security definer
set search_path = public, pg_temp
as $$
    update public.trucks
       set views = coalesce(views, 0) + 1
     where id = p_truck_id;
$$;

-- Tracking analytics (page views + clics CTA)
create or replace function public.track_event(
    p_event_type text,
    p_page text,
    p_data jsonb default '{}'::jsonb
)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_ua text;
begin
    begin
        v_ua := current_setting('request.headers', true)::json ->> 'user-agent';
    exception when others then
        v_ua := '';
    end;

    insert into public.analytics (id, event_type, page, data, ip, user_agent, timestamp)
    values (
        gen_random_uuid()::text,
        left(coalesce(p_event_type, ''), 60),
        left(coalesce(p_page, ''), 300),
        coalesce(p_data, '{}'::jsonb),
        '',
        left(coalesce(v_ua, ''), 300),
        now()
    );
end;
$$;

-- Soumission d'un lead (validation + limite 5 / 10 min / IP)
create or replace function public.submit_lead(
    p_name text,
    p_email text,
    p_phone text default '',
    p_truck_id text default '',
    p_message text default '',
    p_source text default '',
    p_interest text default '',
    p_lead_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
    v_name text := left(trim(coalesce(p_name, '')), 120);
    v_email text := left(trim(coalesce(p_email, '')), 200);
    v_phone text := left(trim(coalesce(p_phone, '')), 40);
    v_message text := left(trim(coalesce(p_message, '')), 4000);
    v_truck_id text := left(trim(coalesce(p_truck_id, '')), 80);
    v_source text := left(trim(coalesce(nullif(p_source, ''), nullif(p_interest, ''), 'website')), 120);
    v_interest text := left(trim(coalesce(p_interest, '')), 120);
    v_ip text := 'unknown';
    v_count integer;
    v_id uuid := coalesce(p_lead_id, gen_random_uuid());
    v_headers json;
begin
    if v_name = '' then
        raise exception 'name_required' using errcode = 'P0001';
    end if;
    if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]{2,}$' then
        raise exception 'invalid_email' using errcode = 'P0001';
    end if;

    begin
        v_headers := current_setting('request.headers', true)::json;
        v_ip := coalesce(nullif(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1), ''), 'unknown');
    exception when others then
        v_ip := 'unknown';
    end;

    select count(*) into v_count
      from public.leads
     where ip = v_ip and date > now() - interval '10 minutes';
    if v_count >= 5 then
        raise exception 'rate_limited' using errcode = 'P0001';
    end if;

    insert into public.leads (id, name, email, phone, message, truck_id, source, date, status, interest, created_at, ip, notified)
    values (v_id::text, v_name, v_email, v_phone, v_message, v_truck_id, v_source, now(), 'new', v_interest, now(), v_ip, false);

    return jsonb_build_object('id', v_id::text);
end;
$$;

revoke all on function public.increment_truck_views(text) from public;
revoke all on function public.track_event(text, text, jsonb) from public;
revoke all on function public.submit_lead(text, text, text, text, text, text, text, uuid) from public;
grant execute on function public.increment_truck_views(text) to anon, authenticated;
grant execute on function public.track_event(text, text, jsonb) to anon, authenticated;
grant execute on function public.submit_lead(text, text, text, text, text, text, text, uuid) to anon, authenticated;

-- Statistiques agrégées du dashboard admin (évite de transférer 87k lignes)
create or replace function public.dashboard_stats(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_days integer := greatest(1, least(coalesce(p_days, 30), 365));
    v_since timestamptz := now() - make_interval(days => v_days);
    v_result jsonb;
begin
    if not public.is_admin() then
        raise exception 'forbidden' using errcode = 'P0001';
    end if;

    with views as (
        select * from public.analytics
         where timestamp >= v_since
           and coalesce(event_type, '') in ('', 'page_view')
    ),
    days as (
        select generate_series(
            (now() - make_interval(days => v_days - 1))::date,
            now()::date,
            interval '1 day'
        )::date as d
    ),
    daily as (
        select d.d::text as label,
               (select count(*) from views v where v.timestamp::date = d.d) as cnt
          from days d
    ),
    dev as (
        select coalesce(nullif(data ->> 'device_type', ''), 'unknown') as label, count(*) as cnt
          from views group by 1 order by 2 desc
    ),
    src as (
        select coalesce(nullif(data ->> 'source', ''), 'direct') as label, count(*) as cnt
          from views group by 1 order by 2 desc
    ),
    fleet as (
        select count(*)::int as total,
               count(*) filter (where status = 'available')::int as available,
               count(*) filter (where status = 'rented')::int as rented,
               count(*) filter (where status = 'sold')::int as sold,
               coalesce(sum(price), 0)::bigint as fleet_value
          from public.trucks
    ),
    leads as (
        select count(*)::int as total,
               count(*) filter (where status = 'new')::int as new_count
          from public.leads
    ),
    recent as (
        select coalesce(jsonb_agg(row_to_json(l) order by l.date desc), '[]'::jsonb)
          from (
            select id, name, email, phone, message, truck_id, source, status, date, created_at
              from public.leads order by date desc limit 8
          ) l
    ),
    top as (
        select coalesce(jsonb_agg(row_to_json(t) order by t.views desc), '[]'::jsonb)
          from (
            select id, title, slug, category, price, status, views, images
              from public.trucks order by coalesce(views, 0) desc limit 5
          ) t
    )
    select jsonb_build_object(
        'analytics', jsonb_build_object(
            'total_views', (select count(*) from views),
            'daily_views', jsonb_build_object(
                'labels', (select coalesce(jsonb_agg(label order by label), '[]'::jsonb) from daily),
                'data', (select coalesce(jsonb_agg(cnt order by label), '[]'::jsonb) from daily)
            ),
            'devices', jsonb_build_object(
                'labels', (select coalesce(jsonb_agg(label order by cnt desc), '[]'::jsonb) from dev),
                'data', (select coalesce(jsonb_agg(cnt order by cnt desc), '[]'::jsonb) from dev)
            ),
            'sources', jsonb_build_object(
                'labels', (select coalesce(jsonb_agg(label order by cnt desc), '[]'::jsonb) from src),
                'data', (select coalesce(jsonb_agg(cnt order by cnt desc), '[]'::jsonb) from src)
            )
        ),
        'fleet_stats', (select row_to_json(fleet) from fleet),
        'total_leads', (select total from leads),
        'new_leads', (select new_count from leads),
        'recent_leads', (select * from recent),
        'most_viewed', (select * from top)
    ) into v_result;

    return v_result;
end;
$$;

revoke all on function public.dashboard_stats(integer) from public;
grant execute on function public.dashboard_stats(integer) to authenticated;

-- Liste des conversations (admin chat)
create or replace function public.admin_chat_sessions()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
    v_result jsonb;
begin
    if not public.is_admin() then
        raise exception 'forbidden' using errcode = 'P0001';
    end if;

    select coalesce(jsonb_agg(row_to_json(x) order by x.sort_ts desc), '[]'::jsonb)
      into v_result
      from (
        select s.id, s.visitor_id, s.visitor_name, s.visitor_email, s.channel_id,
               s.status, s.page, s.created_at, s.admin_last_read_at, s.visitor_last_read_at,
               s.last_message_at,
               (select row_to_json(m) from (
                    select id, session_id, sender, sender_name, body, attachments,
                           quoted_message_id, read_by_admin, read_by_visitor, deleted_at, created_at
                      from public.chat_messages cm
                     where cm.session_id = s.id
                     order by cm.created_at desc limit 1
                ) m) as last_message,
               (select count(*)::int from public.chat_messages cm
                 where cm.session_id = s.id and cm.sender = 'visitor'
                   and cm.deleted_at is null
                   and (s.admin_last_read_at is null or cm.created_at > s.admin_last_read_at)) as unread_count,
               coalesce((select max(cm.created_at) from public.chat_messages cm where cm.session_id = s.id), s.created_at) as sort_ts
          from public.chat_sessions s
      ) x;

    return coalesce(v_result, '[]'::jsonb);
end;
$$;

revoke all on function public.admin_chat_sessions() from public;
grant execute on function public.admin_chat_sessions() to authenticated;

-- ───────────────────────────────────────────────────────────────────
-- 5. Row Level Security
-- ───────────────────────────────────────────────────────────────────

-- Grants (les tables créées par SQL n'héritent pas toujours des grants Supabase)
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on all tables in schema public to anon, authenticated;
grant usage, select on all sequences in schema public to anon, authenticated;

-- Activer RLS sur toutes les tables publiques
alter table public.trucks enable row level security;
alter table public.leads enable row level security;
alter table public.analytics enable row level security;
alter table public.testimonials enable row level security;
alter table public.settings enable row level security;
alter table public.chat_sessions enable row level security;
alter table public.chat_messages enable row level security;
alter table public.chat_reactions enable row level security;
alter table public.push_subscriptions enable row level security;
alter table public.quick_replies enable row level security;
alter table public.admins enable row level security;

-- ── trucks ──
drop policy if exists trucks_public_read on public.trucks;
drop policy if exists trucks_admin_insert on public.trucks;
drop policy if exists trucks_admin_update on public.trucks;
drop policy if exists trucks_admin_delete on public.trucks;
create policy trucks_public_read on public.trucks
    for select using (true);
create policy trucks_admin_insert on public.trucks
    for insert to authenticated with check (public.is_admin());
create policy trucks_admin_update on public.trucks
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy trucks_admin_delete on public.trucks
    for delete to authenticated using (public.is_admin());

-- ── testimonials ──
drop policy if exists testimonials_public_read on public.testimonials;
drop policy if exists testimonials_admin_insert on public.testimonials;
drop policy if exists testimonials_admin_update on public.testimonials;
drop policy if exists testimonials_admin_delete on public.testimonials;
create policy testimonials_public_read on public.testimonials
    for select using (true);
create policy testimonials_admin_insert on public.testimonials
    for insert to authenticated with check (public.is_admin());
create policy testimonials_admin_update on public.testimonials
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy testimonials_admin_delete on public.testimonials
    for delete to authenticated using (public.is_admin());

-- ── settings ──
drop policy if exists settings_public_read on public.settings;
drop policy if exists settings_admin_insert on public.settings;
drop policy if exists settings_admin_update on public.settings;
drop policy if exists settings_admin_delete on public.settings;
create policy settings_public_read on public.settings
    for select using (true);
create policy settings_admin_insert on public.settings
    for insert to authenticated with check (public.is_admin());
create policy settings_admin_update on public.settings
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy settings_admin_delete on public.settings
    for delete to authenticated using (public.is_admin());

-- ── leads (insertion publique uniquement via RPC submit_lead) ──
drop policy if exists leads_admin_select on public.leads;
drop policy if exists leads_admin_insert on public.leads;
drop policy if exists leads_admin_update on public.leads;
drop policy if exists leads_admin_delete on public.leads;
create policy leads_admin_select on public.leads
    for select to authenticated using (public.is_admin());
create policy leads_admin_insert on public.leads
    for insert to authenticated with check (public.is_admin());
create policy leads_admin_update on public.leads
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy leads_admin_delete on public.leads
    for delete to authenticated using (public.is_admin());

-- ── analytics (insertion via RPC track_event) ──
drop policy if exists analytics_admin_select on public.analytics;
drop policy if exists analytics_admin_delete on public.analytics;
create policy analytics_admin_select on public.analytics
    for select to authenticated using (public.is_admin());
create policy analytics_admin_delete on public.analytics
    for delete to authenticated using (public.is_admin());

-- ── admins (lecture de son propre enregistrement) ──
drop policy if exists admins_select_self on public.admins;
create policy admins_select_self on public.admins
    for select to authenticated using (user_id = auth.uid() or public.is_admin());

-- ── push_subscriptions ──
drop policy if exists push_admin_select on public.push_subscriptions;
drop policy if exists push_admin_insert on public.push_subscriptions;
drop policy if exists push_admin_update on public.push_subscriptions;
drop policy if exists push_admin_delete on public.push_subscriptions;
create policy push_admin_select on public.push_subscriptions
    for select to authenticated using (public.is_admin());
create policy push_admin_insert on public.push_subscriptions
    for insert to authenticated with check (public.is_admin());
create policy push_admin_update on public.push_subscriptions
    for update to authenticated using (public.is_admin()) with check (public.is_admin());
create policy push_admin_delete on public.push_subscriptions
    for delete to authenticated using (public.is_admin());

-- ── quick_replies ──
drop policy if exists quick_replies_admin_all on public.quick_replies;
create policy quick_replies_admin_all on public.quick_replies
    for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ── chat_sessions ──
drop policy if exists chat_sessions_select on public.chat_sessions;
drop policy if exists chat_sessions_insert on public.chat_sessions;
drop policy if exists chat_sessions_update on public.chat_sessions;
drop policy if exists chat_sessions_delete on public.chat_sessions;
create policy chat_sessions_select on public.chat_sessions
    for select to authenticated using (public.is_admin() or visitor_id = auth.uid()::text);
create policy chat_sessions_insert on public.chat_sessions
    for insert to authenticated with check (public.is_admin() or visitor_id = auth.uid()::text);
create policy chat_sessions_update on public.chat_sessions
    for update to authenticated using (public.is_admin() or visitor_id = auth.uid()::text)
    with check (public.is_admin() or visitor_id = auth.uid()::text);
create policy chat_sessions_delete on public.chat_sessions
    for delete to authenticated using (public.is_admin());

-- ── chat_messages ──
drop policy if exists chat_messages_select on public.chat_messages;
drop policy if exists chat_messages_insert on public.chat_messages;
drop policy if exists chat_messages_update on public.chat_messages;
drop policy if exists chat_messages_delete on public.chat_messages;
create policy chat_messages_select on public.chat_messages
    for select to authenticated using (public.is_admin() or public.is_visitor_session(session_id));
create policy chat_messages_insert on public.chat_messages
    for insert to authenticated with check (
        (public.is_admin() and sender = 'admin')
        or (public.is_visitor_session(session_id) and sender = 'visitor')
    );
create policy chat_messages_update on public.chat_messages
    for update to authenticated using (
        public.is_admin() or (public.is_visitor_session(session_id) and sender = 'visitor')
    ) with check (
        public.is_admin() or (public.is_visitor_session(session_id) and sender = 'visitor')
    );
create policy chat_messages_delete on public.chat_messages
    for delete to authenticated using (public.is_admin());

-- ── chat_reactions ──
drop policy if exists chat_reactions_select on public.chat_reactions;
drop policy if exists chat_reactions_insert on public.chat_reactions;
drop policy if exists chat_reactions_delete on public.chat_reactions;
create policy chat_reactions_select on public.chat_reactions
    for select to authenticated using (public.is_admin() or public.is_visitor_message(message_id));
create policy chat_reactions_insert on public.chat_reactions
    for insert to authenticated with check (
        public.is_admin() or (public.is_visitor_message(message_id) and reactor_id = auth.uid()::text)
    );
create policy chat_reactions_delete on public.chat_reactions
    for delete to authenticated using (
        public.is_admin() or (public.is_visitor_message(message_id) and reactor_id = auth.uid()::text)
    );

-- ───────────────────────────────────────────────────────────────────
-- 6. Realtime (postgres_changes sur les tables de chat)
-- ───────────────────────────────────────────────────────────────────

alter table public.chat_messages replica identity full;
alter table public.chat_sessions replica identity full;
alter table public.chat_reactions replica identity full;

do $$
begin
    if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public' and tablename = 'chat_messages'
    ) then
        alter publication supabase_realtime add table public.chat_messages;
    end if;
    if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public' and tablename = 'chat_sessions'
    ) then
        alter publication supabase_realtime add table public.chat_sessions;
    end if;
    if not exists (
        select 1 from pg_publication_tables
         where pubname = 'supabase_realtime'
           and schemaname = 'public' and tablename = 'chat_reactions'
    ) then
        alter publication supabase_realtime add table public.chat_reactions;
    end if;
end $$;
