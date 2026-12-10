-- Production migration: administrator-approved nomination soft merge.
-- Administrator-approved soft merge. Original nomination rows, votes, and related
-- records remain intact; only nominations.merged_into_id is changed.
-- Authorization is based on public.profiles.role for auth.uid(), never browser
-- localStorage, user-editable user_metadata, or a hard-coded email address.

alter table public.nominations
  add column if not exists merged_into_id integer
  references public.nominations(id) on delete restrict;

create index if not exists idx_nominations_merged_into_id
  on public.nominations(merged_into_id);

create table if not exists public.nomination_merge_audit (
  id bigint generated always as identity primary key,
  primary_nomination_id integer not null references public.nominations(id) on delete restrict,
  duplicate_nomination_ids integer[] not null,
  previous_merge_state jsonb not null,
  performed_by uuid not null references auth.users(id) on delete restrict,
  performed_at timestamptz not null default now(),
  undone_at timestamptz,
  undone_by uuid references auth.users(id) on delete restrict,
  undo_reason text,
  merge_reason text,
  constraint nomination_merge_audit_undo_fields_ck check (
    (undone_at is null and undone_by is null and undo_reason is null)
    or (undone_at is not null and undone_by is not null and length(btrim(undo_reason)) >= 10)
  )
);

alter table public.nomination_merge_audit
  add column if not exists undone_at timestamptz,
  add column if not exists undone_by uuid references auth.users(id) on delete restrict,
  add column if not exists undo_reason text;

alter table public.nomination_merge_audit
  add column if not exists merge_reason text;
  
update public.nomination_merge_audit
set merge_reason = 'Legacy merge; original reason was not recorded.'
where merge_reason is null;

alter table public.nomination_merge_audit
  alter column merge_reason set not null;

do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint
    where conname = 'nomination_merge_audit_undo_fields_ck'
      and conrelid = 'public.nomination_merge_audit'::regclass
  ) then
    alter table public.nomination_merge_audit
      add constraint nomination_merge_audit_undo_fields_ck check (
        (undone_at is null and undone_by is null and undo_reason is null)
        or (undone_at is not null and undone_by is not null and length(btrim(undo_reason)) >= 10)
      );
  end if;
end $$;

-- Keep the audit table owned by the nominations owner so the tightly scoped
-- SECURITY DEFINER routines can write audit rows while normal clients cannot.
do $$
declare v_owner name;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_owner
  from pg_catalog.pg_class c where c.oid = 'public.nominations'::regclass;
  execute pg_catalog.format('alter table public.nomination_merge_audit owner to %I', v_owner);
end $$;

alter table public.nomination_merge_audit enable row level security;
revoke all on public.nomination_merge_audit from public, anon, authenticated;
grant select on public.nomination_merge_audit to authenticated, service_role;

-- Keep the administrator helper callable only by signed-in users. It lives in
-- public because authenticated users already have API schema access; do not
-- change usage grants on the existing private schema or its vote trigger.

-- Read-only authorization helper. It answers only whether the current caller
-- has an approved administrator role; it does not reveal profile data.
create or replace function public.is_toyp_nomination_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select auth.uid() is not null and exists (
    select 1 from public.profiles p
    where p.id = auth.uid()
      and p.role in ('admin', 'super-admin')
  );
$$;

do $$
declare v_owner name;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_owner
  from pg_catalog.pg_class c where c.oid = 'public.profiles'::regclass;
  execute pg_catalog.format(
    'alter function public.is_toyp_nomination_admin() owner to %I', v_owner
  );
end $$;

revoke all on function public.is_toyp_nomination_admin() from public, anon, authenticated;
grant execute on function public.is_toyp_nomination_admin() to authenticated;

drop policy if exists "TOYP administrators can read nomination merge audit"
  on public.nomination_merge_audit;
create policy "TOYP administrators can read nomination merge audit"
  on public.nomination_merge_audit
  for select to authenticated
  using ((select public.is_toyp_nomination_admin()));

-- Block direct client writes to merged_into_id. Only the database-owner context
-- of the two audited SECURITY DEFINER routines can change the relationship.
create or replace function public.guard_nomination_merge_link()
returns trigger
language plpgsql
set search_path = ''
as $$
declare v_table_owner name;
begin
  if (tg_op = 'INSERT' and new.merged_into_id is not null)
     or (tg_op = 'UPDATE' and new.merged_into_id is distinct from old.merged_into_id) then
    select pg_catalog.pg_get_userbyid(c.relowner) into v_table_owner
    from pg_catalog.pg_class c where c.oid = 'public.nominations'::regclass;
    if current_user <> v_table_owner then
      raise exception 'Merge relationships can only be changed through an authorised operation'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists nominations_guard_merge_link on public.nominations;
create trigger nominations_guard_merge_link
before insert or update of merged_into_id on public.nominations
for each row execute function public.guard_nomination_merge_link();

-- Name-only similarity helper: token Dice + Levenshtein, matching the dashboard.
create or replace function public.nomination_name_similarity(p_left text, p_right text)
returns double precision
language plpgsql
immutable
set search_path = ''
as $nominee_similarity$
declare
  v_left text := pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.regexp_replace(
        normalize(pg_catalog.btrim(coalesce(p_left, '')), NFKD),
        U&'[\\0300-\\036F]', '', 'g'
      )),
      '[^a-z0-9 ]', ' ', 'g'
    ),
    '[[:space:]]+', ' ', 'g'
  ));
  v_right text := pg_catalog.btrim(pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.lower(pg_catalog.regexp_replace(
        normalize(pg_catalog.btrim(coalesce(p_right, '')), NFKD),
        U&'[\\0300-\\036F]', '', 'g'
      )),
      '[^a-z0-9 ]', ' ', 'g'
    ),
    '[[:space:]]+', ' ', 'g'
  ));
  v_a text[];
  v_b text[];
  v_prev integer[];
  v_curr integer[];
  v_i integer;
  v_j integer;
  v_shared integer := 0;
  v_distance integer;
  v_token_score double precision;
  v_lev_score double precision;
begin
  if v_left = '' or v_right = '' then return 0; end if;
  if v_left = v_right then return 1; end if;

  v_a := pg_catalog.string_to_array(v_left, ' ');
  v_b := pg_catalog.string_to_array(v_right, ' ');

  select pg_catalog.count(*)::integer into v_shared
  from pg_catalog.unnest(v_a) as a(token)
  where a.token <> '' and a.token = any(v_b);

  v_token_score := (2.0 * v_shared) /
    greatest(1, pg_catalog.cardinality(v_a) + pg_catalog.cardinality(v_b));

  v_prev := array(select generate_series(0, pg_catalog.length(v_right)));
  for v_i in 1..pg_catalog.length(v_left) loop
    v_curr := array_fill(0, array[pg_catalog.length(v_right) + 1]);
    v_curr[1] := v_i;
    for v_j in 1..pg_catalog.length(v_right) loop
      v_curr[v_j + 1] := least(
        v_curr[v_j] + 1,
        v_prev[v_j + 1] + 1,
        v_prev[v_j] + case
          when pg_catalog.substr(v_left, v_i, 1) = pg_catalog.substr(v_right, v_j, 1)
          then 0 else 1 end
      );
    end loop;
    v_prev := v_curr;
  end loop;

  v_distance := v_prev[pg_catalog.length(v_right) + 1];
  v_lev_score := 1.0 - v_distance::double precision /
    greatest(pg_catalog.length(v_left), pg_catalog.length(v_right));
  return greatest(v_token_score, v_lev_score);
end;
$nominee_similarity$;

revoke all on function public.nomination_name_similarity(text, text) from public, anon, authenticated;

create or replace function public.merge_nomination_records(
  p_primary_id integer,
  p_duplicate_ids integer[],
  p_reason text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_category text;
  v_requested integer;
  v_found integer;
  v_updated integer;
  v_previous_state jsonb;
begin
  if v_actor is null or not public.is_toyp_nomination_admin() then
    raise exception 'Not authorised to merge nomination records' using errcode = '42501';
  end if;

  if p_reason is null or length(btrim(p_reason)) < 10 or length(btrim(p_reason)) > 1000 then
    raise exception 'A merge reason of 10 to 1000 characters is required' using errcode = '22023';
  end if;

  if p_primary_id is null or p_duplicate_ids is null
     or pg_catalog.cardinality(p_duplicate_ids) < 1
     or pg_catalog.cardinality(p_duplicate_ids) > 50
     or pg_catalog.array_position(p_duplicate_ids, null) is not null
     or p_primary_id = any(p_duplicate_ids) then
    raise exception 'Choose one primary record and between 1 and 50 different duplicate records'
      using errcode = '22023';
  end if;

  select pg_catalog.count(distinct x.id)::integer into v_requested
  from pg_catalog.unnest(p_duplicate_ids) as x(id);
  if v_requested <> pg_catalog.cardinality(p_duplicate_ids) then
    raise exception 'Duplicate record IDs were supplied more than once' using errcode = '22023';
  end if;

  -- Lock all selected rows in stable order.
  perform 1 from public.nominations n
  where n.id = any(pg_catalog.array_append(p_duplicate_ids, p_primary_id))
  order by n.id for update;

  select n.category into v_category
  from public.nominations n
  where n.id = p_primary_id and n.merged_into_id is null;
  if not found or v_category is null then
    raise exception 'Primary record does not exist, is already merged, or has no award category' using errcode = '22023';
  end if;

  -- Do not impose voting eligibility at merge time. The existing votes
  -- trigger and browser-vote RPC remain authoritative for every new ballot.
  -- Merging changes display grouping only; it never makes a nomination eligible.

  select pg_catalog.count(*)::integer into v_found
  from public.nominations n
  where n.id = any(p_duplicate_ids)
    and n.merged_into_id is null
    and n.category is not distinct from v_category;
  if v_found <> v_requested then
    raise exception 'Every duplicate must exist, be unmerged, and belong to the same category'
      using errcode = '22023';
  end if;

  -- Enforce the dashboard's name-only similarity rule in the database.
  if exists (
    select 1
    from public.nominations d
    join public.nominations p on p.id = p_primary_id
    where d.id = any(p_duplicate_ids)
      and public.nomination_name_similarity(d.nominee_name, p.nominee_name) < 0.84
  ) then
    raise exception 'Each duplicate must have a sufficiently similar nominee name to the primary nomination'
      using errcode = '22023';
  end if;

  if exists (select 1 from public.nominations child
             where child.merged_into_id = any(p_duplicate_ids)) then
    raise exception 'A selected duplicate already has linked records; review its existing group'
      using errcode = '22023';
  end if;

  select pg_catalog.jsonb_agg(
    pg_catalog.jsonb_build_object('id', n.id, 'merged_into_id', n.merged_into_id)
    order by n.id
  ) into v_previous_state
  from public.nominations n where n.id = any(p_duplicate_ids);

  update public.nominations
  set merged_into_id = p_primary_id, updated_at = pg_catalog.now()
  where id = any(p_duplicate_ids) and merged_into_id is null;
  get diagnostics v_updated = row_count;

  if v_updated <> v_requested then
    raise exception 'Not all selected records could be linked; transaction cancelled'
      using errcode = '40001';
  end if;

  insert into public.nomination_merge_audit(
    primary_nomination_id, duplicate_nomination_ids, previous_merge_state, performed_by, merge_reason
  ) values (
    p_primary_id, p_duplicate_ids, coalesce(v_previous_state, '[]'::jsonb), v_actor, btrim(p_reason)
  );

  return v_updated;
end;
$$;

create or replace function public.undo_nomination_merge(
  p_audit_id bigint,
  p_reason text
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_audit public.nomination_merge_audit%rowtype;
  v_involved integer[];
  v_count integer;
  v_updated integer;
begin
  if v_actor is null or not public.is_toyp_nomination_admin() then
    raise exception 'Not authorised to reverse nomination merges' using errcode = '42501';
  end if;
  if p_audit_id is null or p_reason is null or length(btrim(p_reason)) < 10 then
    raise exception 'A merge audit ID and a reason of at least 10 characters are required'
      using errcode = '22023';
  end if;

  select * into v_audit
  from public.nomination_merge_audit
  where id = p_audit_id
  for update;
  if not found then
    raise exception 'Merge audit entry not found' using errcode = '22023';
  end if;
  if v_audit.undone_at is not null then
    raise exception 'This merge has already been reversed' using errcode = '22023';
  end if;

  v_involved := pg_catalog.array_append(v_audit.duplicate_nomination_ids, v_audit.primary_nomination_id);

  perform 1 from public.nominations n
  where n.id = any(v_involved) order by n.id for update;

  select pg_catalog.count(*)::integer into v_count
  from public.nominations n
  where n.id = any(v_audit.duplicate_nomination_ids)
    and n.merged_into_id = v_audit.primary_nomination_id;
  if v_count <> pg_catalog.cardinality(v_audit.duplicate_nomination_ids) then
    raise exception 'Current links no longer match this audit entry; reversal blocked for manual review'
      using errcode = '22023';
  end if;

  if exists (
    select 1 from public.nominations n
    where n.id = v_audit.primary_nomination_id and n.merged_into_id is not null
  ) or exists (
    select 1 from public.nominations child
    where child.merged_into_id = any(v_audit.duplicate_nomination_ids)
  ) then
    raise exception 'Later merge dependencies exist; reversal would be unsafe'
      using errcode = '22023';
  end if;

  -- Refuse reversal if any later merge audit involved these records.
  if exists (
    select 1 from public.nomination_merge_audit later
    where (later.performed_at, later.id) > (v_audit.performed_at, v_audit.id)
      and later.undone_at is null
      and (
        later.primary_nomination_id = any(v_involved)
        or later.duplicate_nomination_ids && v_involved
      )
  ) then
    raise exception 'A later merge operation references these records; reversal blocked'
      using errcode = '22023';
  end if;

  update public.nominations
  set merged_into_id = null, updated_at = pg_catalog.now()
  where id = any(v_audit.duplicate_nomination_ids)
    and merged_into_id = v_audit.primary_nomination_id;
  get diagnostics v_updated = row_count;

  if v_updated <> pg_catalog.cardinality(v_audit.duplicate_nomination_ids) then
    raise exception 'Not all links could be reversed; transaction cancelled' using errcode = '40001';
  end if;

  update public.nomination_merge_audit
  set undone_at = pg_catalog.now(), undone_by = v_actor, undo_reason = btrim(p_reason)
  where id = v_audit.id;

  return v_updated;
end;
$$;

-- All privileged routines run with the relevant table owners' rights. Their
-- bodies independently require auth.uid() and a role in public.profiles.
do $$
declare v_nominations_owner name;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_nominations_owner
  from pg_catalog.pg_class c where c.oid = 'public.nominations'::regclass;
  -- Both RPCs update nominations; use that table's owner so the merge-link
  -- guard sees the same trusted execution role during merge and reversal.
  execute pg_catalog.format(
    'alter function public.merge_nomination_records(integer, integer[], text) owner to %I',
    v_nominations_owner
  );
  execute pg_catalog.format(
    'alter function public.undo_nomination_merge(bigint, text) owner to %I',
    v_nominations_owner
  );
end $$;

revoke all on function public.merge_nomination_records(integer, integer[], text) from public, anon, authenticated;
revoke all on function public.undo_nomination_merge(bigint, text) from public, anon, authenticated;
grant execute on function public.merge_nomination_records(integer, integer[], text) to authenticated;
grant execute on function public.undo_nomination_merge(bigint, text) to authenticated;

-- Explicitly no DELETE policy/grant on audit; merge history is append-only except
-- the one-way reversal metadata written by the guarded undo function.


-- Voting summaries retain the original vote rows and nomination IDs. These
-- functions only resolve each nomination to its primary record for display.
-- The legacy authenticated-vote summary continues to count public.votes only.
create or replace function public.get_nominee_vote_counts()
returns table(nominee_name text, category text, vote_count bigint)
language sql
stable
set search_path = ''
as $$
  with vote_totals as (
    select coalesce(n.merged_into_id, n.id) as primary_id,
           v.category,
           pg_catalog.count(*)::bigint as vote_count
    from public.votes v
    join public.nominations n on n.id = v.nomination_id
    group by coalesce(n.merged_into_id, n.id), v.category
  )
  select primary_nominee.nominee_name, primary_nominee.category, totals.vote_count
  from vote_totals totals
  join public.nominations primary_nominee on primary_nominee.id = totals.primary_id
  where primary_nominee.merged_into_id is null
  order by primary_nominee.category, totals.vote_count desc;
$$;

-- Public standings retain the exact eligibility rules of the existing voting
-- trigger and browser-vote RPC. A primary nominee must itself be eligible;
-- merged members' historical votes are added to that primary for display.
-- The existing votes trigger and submit_browser_vote RPC are intentionally
-- left unchanged. New ballots continue to pass the primary nomination ID.

-- Keep administrator summary fields and authorization unchanged, but resolve
-- each vote's nomination to the primary ID for nominee-level reporting.
create or replace function public.get_admin_voting_summary()
returns jsonb
language plpgsql
set search_path to 'pg_catalog', 'public'
as $function$
declare
  result jsonb;
begin
  if auth.uid() is null
     or (auth.jwt() ->> 'email') is distinct from 'admin@jcinuniben.com' then
    raise exception 'Not authorised to view global voting statistics'
      using errcode = '42501';
  end if;

  select jsonb_build_object(
    'total_votes', count(*)::bigint,
    'votes_today', count(*) filter (
      where v.created_at >= (
        date_trunc('day', now() at time zone 'Africa/Lagos') at time zone 'Africa/Lagos'
      )
      and v.created_at < (
        (date_trunc('day', now() at time zone 'Africa/Lagos') + interval '1 day')
        at time zone 'Africa/Lagos'
      )
    )::bigint,
    'unique_voters', count(distinct v.voter_id)::bigint,
    'nominee_counts', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'nomination_id', grouped.primary_id,
          'nominee_name', primary_nominee.nominee_name,
          'category', grouped.category,
          'vote_count', grouped.vote_count
        )
        order by grouped.category, grouped.vote_count desc, primary_nominee.nominee_name
      )
      from (
        select coalesce(n.merged_into_id, n.id) primary_id,
               v2.category, count(*)::bigint vote_count
        from public.votes v2
        join public.nominations n on n.id = v2.nomination_id
        group by coalesce(n.merged_into_id, n.id), v2.category
      ) grouped
      join public.nominations primary_nominee on primary_nominee.id = grouped.primary_id
    ), '[]'::jsonb),
    'recent_activity', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'created_at', activity.created_at,
          'category', activity.category,
          'nominee_name', activity.nominee_name
        ) order by activity.created_at desc
      )
      from (
        select v3.created_at, v3.category, primary_nominee.nominee_name
        from public.votes v3
        join public.nominations n on n.id = v3.nomination_id
        join public.nominations primary_nominee on primary_nominee.id = coalesce(n.merged_into_id, n.id)
        order by v3.created_at desc
        limit 50
      ) activity
    ), '[]'::jsonb)
  ) into result
  from public.votes v;

  return coalesce(result, jsonb_build_object(
    'total_votes', 0, 'votes_today', 0, 'unique_voters', 0,
    'nominee_counts', '[]'::jsonb, 'recent_activity', '[]'::jsonb
  ));
end;
$function$;

create or replace function public.get_public_voting_standings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with eligible_nominees as (
    select n.id, n.nominee_name, n.category
    from public.nominations n
    where n.merged_into_id is null
      and n.ready_for_voting is true
  ),
  vote_totals as (
    select coalesce(n.merged_into_id, n.id) as primary_id,
           v.category,
           pg_catalog.count(v.id)::bigint as vote_count
    from public.votes v
    join public.nominations n on n.id = v.nomination_id
    group by coalesce(n.merged_into_id, n.id), v.category
  ),
  nominee_totals as (
    select e.id as nominee_id, e.nominee_name, e.category,
           coalesce(t.vote_count, 0)::bigint as vote_count
    from eligible_nominees e
    left join vote_totals t
      on t.primary_id = e.id and t.category = e.category
  )
  select pg_catalog.jsonb_build_object(
    'voting_open',
    coalesce((
      select s.value = 'true'
      from public.settings s
      where s.key = 'voting_open'
      limit 1
    ), false),
    'total_votes',
    coalesce((select pg_catalog.sum(nt.vote_count) from nominee_totals nt), 0),
    'nominees',
    coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'nominee_name', nt.nominee_name,
          'category', nt.category,
          'vote_count', nt.vote_count
        )
        order by nt.category, nt.vote_count desc, nt.nominee_name
      )
      from nominee_totals nt
    ), '[]'::jsonb)
  );
$$;

create or replace function public.get_public_browser_voting_standings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with eligible as (
    select n.id, n.nominee_name, n.category
    from public.nominations n
    where n.merged_into_id is null
      and n.ready_for_voting is true
      and n.stage = 'finalist'
  ),
  vote_totals as (
    select coalesce(n.merged_into_id, n.id) as primary_id,
           v.category,
           pg_catalog.count(*)::bigint as vote_count
    from public.votes v
    join public.nominations n on n.id = v.nomination_id
    group by coalesce(n.merged_into_id, n.id), v.category
    union all
    select coalesce(n.merged_into_id, n.id) as primary_id,
           bv.category,
           pg_catalog.count(*)::bigint as vote_count
    from public.browser_votes bv
    join public.nominations n on n.id = bv.nomination_id
    group by coalesce(n.merged_into_id, n.id), bv.category
  ),
  totals as (
    select e.id, e.nominee_name, e.category,
           coalesce(pg_catalog.sum(vt.vote_count), 0)::bigint as vote_count
    from eligible e
    left join vote_totals vt
      on vt.primary_id = e.id and vt.category = e.category
    group by e.id, e.nominee_name, e.category
  ),
  settings_state as (
    select
      coalesce(bool_or(s.value = 'true') filter (where s.key='voting_open'), false) as enabled,
      max(nullif(s.value,'')::timestamptz) filter (where s.key='voting_start_time') as starts,
      max(nullif(s.value,'')::timestamptz) filter (where s.key='voting_close_time') as closes,
      coalesce(max(s.value) filter (where s.key='voting_control_mode'), 'manual') as control_mode
    from public.settings s
    where s.key in ('voting_open','voting_start_time','voting_close_time','voting_control_mode')
  )
  select jsonb_build_object(
    'voting_open',
      case when ss.control_mode = 'scheduled'
        then (ss.enabled and ss.starts is not null and ss.closes is not null
          and ss.starts < ss.closes and pg_catalog.now() >= ss.starts and pg_catalog.now() < ss.closes)
        else ss.enabled
      end,
    'voting_control_mode', ss.control_mode,
    'total_votes', coalesce((select sum(t.vote_count) from totals t),0),
    'nominees', coalesce((select jsonb_agg(jsonb_build_object(
      'nomination_id', t.id, 'nominee_name', t.nominee_name,
      'category', t.category, 'vote_count', t.vote_count
    ) order by t.category, t.vote_count desc, t.nominee_name) from totals t),'[]'::jsonb)
  )
  from settings_state ss;
$$;

-- Preserve the existing function access model while replacing only its body.
revoke all on function public.get_public_voting_standings() from public;
grant execute on function public.get_public_voting_standings() to anon, authenticated, service_role;
revoke all on function public.get_public_browser_voting_standings() from public;
grant execute on function public.get_public_browser_voting_standings() to anon, authenticated, service_role;
