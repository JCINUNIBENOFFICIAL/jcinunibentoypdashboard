-- Proposal only. This migration is NOT applied to the live Supabase project.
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
grant select on public.nomination_merge_audit to authenticated;

-- Keep the SECURITY DEFINER authorization helper in a non-exposed schema.
create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

-- Read-only authorization helper. It answers only whether the current caller
-- has an approved administrator role; it does not reveal profile data.
create or replace function private.is_toyp_nomination_admin()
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
    'alter function private.is_toyp_nomination_admin() owner to %I', v_owner
  );
end $$;

revoke all on function private.is_toyp_nomination_admin() from public, anon;
grant execute on function private.is_toyp_nomination_admin() to authenticated;

drop policy if exists "TOYP administrators can read nomination merge audit"
  on public.nomination_merge_audit;
create policy "TOYP administrators can read nomination merge audit"
  on public.nomination_merge_audit
  for select to authenticated
  using ((select private.is_toyp_nomination_admin()));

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

drop function if exists public.merge_nomination_records(integer, integer[]);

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
  if v_actor is null or not private.is_toyp_nomination_admin() then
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
  if not found then
    raise exception 'Primary record does not exist or is already merged' using errcode = '22023';
  end if;

  select pg_catalog.count(*)::integer into v_found
  from public.nominations n
  where n.id = any(p_duplicate_ids)
    and n.merged_into_id is null
    and n.category is not distinct from v_category;
  if v_found <> v_requested then
    raise exception 'Every duplicate must exist, be unmerged, and belong to the same category'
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
  if v_actor is null or not private.is_toyp_nomination_admin() then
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
    where later.id <> v_audit.id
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
declare v_nominations_owner name; v_audit_owner name;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_nominations_owner
  from pg_catalog.pg_class c where c.oid = 'public.nominations'::regclass;
  select pg_catalog.pg_get_userbyid(c.relowner) into v_audit_owner
  from pg_catalog.pg_class c where c.oid = 'public.nomination_merge_audit'::regclass;
  execute pg_catalog.format(
    'alter function public.merge_nomination_records(integer, integer[], text) owner to %I',
    v_nominations_owner
  );
  execute pg_catalog.format(
    'alter function public.undo_nomination_merge(bigint, text) owner to %I',
    v_audit_owner
  );
end $$;

revoke all on function public.merge_nomination_records(integer, integer[], text) from public, anon, authenticated;
revoke all on function public.undo_nomination_merge(bigint, text) from public, anon, authenticated;
grant execute on function public.merge_nomination_records(integer, integer[], text) to authenticated;
grant execute on function public.undo_nomination_merge(bigint, text) to authenticated;

-- Explicitly no DELETE policy/grant on audit; merge history is append-only except
-- the one-way reversal metadata written by the guarded undo function.


-- The dashboard's admin voting summary must use the same profile-role authorization
-- as the merge RPCs. Keep vote rows grouped by their ORIGINAL nomination IDs here;
-- the dashboard combines them under the primary nominee without moving vote rows.
create or replace function public.get_admin_voting_summary()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  result jsonb;
begin
  if auth.uid() is null or not exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.role in ('admin', 'super-admin')
  ) then
    raise exception 'Not authorised to view global voting statistics'
      using errcode = '42501';
  end if;

  select pg_catalog.jsonb_build_object(
    'total_votes', pg_catalog.count(*)::bigint,
    'votes_today', pg_catalog.count(*) filter (
      where v.created_at >= (
        pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'Africa/Lagos')
        at time zone 'Africa/Lagos'
      )
      and v.created_at < (
        (pg_catalog.date_trunc('day', pg_catalog.now() at time zone 'Africa/Lagos') + interval '1 day')
        at time zone 'Africa/Lagos'
      )
    )::bigint,
    'unique_voters', pg_catalog.count(distinct v.voter_id)::bigint,
    'nominee_counts', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'nomination_id', grouped.nomination_id,
          'nominee_name', n.nominee_name,
          'category', grouped.category,
          'vote_count', grouped.vote_count
        )
        order by grouped.category, grouped.vote_count desc, n.nominee_name
      )
      from (
        select nomination_id, category, pg_catalog.count(*)::bigint as vote_count
        from public.votes
        group by nomination_id, category
      ) grouped
      join public.nominations n on n.id = grouped.nomination_id
    ), '[]'::jsonb),
    'recent_activity', coalesce((
      select pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'created_at', activity.created_at,
          'category', activity.category,
          'nominee_name', activity.nominee_name
        )
        order by activity.created_at desc
      )
      from (
        select v.created_at, v.category, n.nominee_name
        from public.votes v
        join public.nominations n on n.id = v.nomination_id
        order by v.created_at desc
        limit 50
      ) activity
    ), '[]'::jsonb)
  )
  into result
  from public.votes v;

  return coalesce(result, pg_catalog.jsonb_build_object(
    'total_votes', 0,
    'votes_today', 0,
    'unique_voters', 0,
    'nominee_counts', '[]'::jsonb,
    'recent_activity', '[]'::jsonb
  ));
end;
$function$;

do $$
declare v_votes_owner name;
begin
  select pg_catalog.pg_get_userbyid(c.relowner) into v_votes_owner
  from pg_catalog.pg_class c where c.oid = 'public.votes'::regclass;
  execute pg_catalog.format(
    'alter function public.get_admin_voting_summary() owner to %I',
    v_votes_owner
  );
end $$;

revoke all on function public.get_admin_voting_summary() from public, anon, authenticated;
grant execute on function public.get_admin_voting_summary() to authenticated;
