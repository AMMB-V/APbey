-- Close administrative outcomes as one transaction. Referees are allowed to
-- use this RPC only for matches they are authorised to score, and optimistic
-- locking prevents a double close from racing another device.
create or replace function public.resolve_match_administratively(
  p_match_id uuid,
  p_expected_version integer,
  p_outcome text,
  p_winner_id uuid,
  p_note text default null
)
returns public.matches
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_match public.matches;
  v_previous jsonb;
  v_source_round public.rounds;
  v_target public.matches;
  v_target_round public.rounds;
  v_target_id uuid;
  v_participant uuid;
  v_kind text;
  v_loser uuid;
  v_slot integer;
begin
  if auth.uid() is null then raise exception 'auth_required'; end if;
  if p_outcome not in ('walkover', 'disqualification', 'abandonment', 'third_place') then
    raise exception 'invalid_outcome';
  end if;

  select * into v_match from public.matches where id = p_match_id for update;
  if not found then raise exception 'match_not_found'; end if;
  if v_match.version <> p_expected_version then raise exception 'version_conflict'; end if;
  if v_match.status = 'completed' then raise exception 'match_closed'; end if;
  if v_match.participant1_id is null or v_match.participant2_id is null then
    raise exception 'match_not_ready';
  end if;
  if p_winner_id not in (v_match.participant1_id, v_match.participant2_id) then
    raise exception 'invalid_winner';
  end if;
  if not coalesce(public.manages_tournament(v_match.tournament_id) or public.referees_match(v_match.id), false) then
    raise exception 'forbidden';
  end if;

  v_previous := to_jsonb(v_match);
  v_loser := case when p_winner_id = v_match.participant1_id then v_match.participant2_id else v_match.participant1_id end;
  select * into v_source_round from public.rounds where id = v_match.round_id;

  update public.matches
     set winner_id = p_winner_id,
         is_draw = false,
         status = 'completed',
         outcome = p_outcome,
         outcome_note = nullif(trim(coalesce(p_note, '')), ''),
         finished_at = now(),
         version = version + 1
   where id = p_match_id
   returning * into v_match;

  -- Route both competitors while holding every destination row.  A full
  -- destination is an integrity error, never a silent discarded competitor.
  for v_target_id, v_participant, v_kind in
    select v_match.next_match_winner_id, p_winner_id, 'winner'
    union all
    select v_match.next_match_loser_id, v_loser, 'loser'
  loop
    if v_target_id is null or v_participant is null then continue; end if;
    select * into v_target from public.matches where id = v_target_id for update;
    if not found then raise exception 'next_match_not_found'; end if;
    select * into v_target_round from public.rounds where id = v_target.round_id;
    if v_target.participant1_id = v_participant or v_target.participant2_id = v_participant then continue; end if;

    if v_target_round.bracket = 'grand_final' then
      v_slot := case when v_source_round.bracket = 'winners' then 1 else 2 end;
    elsif v_kind = 'loser' and v_source_round.bracket = 'winners'
      and v_target_round.bracket = 'losers'
      and v_target_round.number = (
        select max(number) from public.rounds where stage_id = v_match.stage_id and bracket = 'losers'
      ) then
      v_slot := 2;
    else
      v_slot := case when mod(v_match.position - 1, 2) = 0 then 1 else 2 end;
    end if;

    if v_slot = 1 and v_target.participant1_id is null then
      update public.matches set participant1_id = v_participant, version = version + 1 where id = v_target_id;
    elsif v_slot = 2 and v_target.participant2_id is null then
      update public.matches set participant2_id = v_participant, version = version + 1 where id = v_target_id;
    elsif v_target.participant1_id is null then
      update public.matches set participant1_id = v_participant, version = version + 1 where id = v_target_id;
    elsif v_target.participant2_id is null then
      update public.matches set participant2_id = v_participant, version = version + 1 where id = v_target_id;
    else
      raise exception 'downstream_match_full';
    end if;
  end loop;

  insert into public.audit_log(table_name, record_id, action, old_data, new_data, actor)
  values ('matches', p_match_id, 'administrative_resolution', v_previous, to_jsonb(v_match), auth.uid());
  return v_match;
end;
$$;

revoke all on function public.resolve_match_administratively(uuid, integer, text, uuid, text) from public, anon;
grant execute on function public.resolve_match_administratively(uuid, integer, text, uuid, text) to authenticated;

-- The following SECURITY DEFINER helpers are implementation details behind
-- authenticated wrappers or are obsolete publication paths. They must not be
-- addressable as direct REST RPC endpoints.
revoke all on function public.adjust_manual_set(uuid, uuid, integer, integer) from public, anon, authenticated;
revoke all on function public.publish_tournament(
  uuid, text, text, text, uuid, public.tournament_status, boolean, integer,
  boolean, numeric, integer, integer, integer, integer, integer, text, text,
  text, timestamptz, timestamptz
) from public, anon, authenticated;
revoke all on function public.record_battle(uuid, uuid, public.finish_type, integer) from public, anon, authenticated;
revoke all on function public.record_penalty(
  uuid, uuid, public.card_type, boolean, integer, uuid, text, uuid, integer
) from public, anon, authenticated;
revoke all on function public.undo_last_battle(uuid, integer) from public, anon, authenticated;
do $$
begin
  if to_regprocedure('public.claim_invitation(text,text)') is not null then
    revoke all on function public.claim_invitation(text, text) from public, anon, authenticated;
  end if;
end;
$$;
