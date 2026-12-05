-- MCQ Master — Bugfix migration 2026-12-05
-- Supabase SQL Editor-এ পুরোটা paste করে Run করো। বারবার run করা নিরাপদ।
-- Fixes: push upsert UPDATE policy · exam retake block + resume · end_at=null
-- review/practice sealing · ranking snapshot flood · bookmarked questions RPC ·
-- practice pagination · answer snapshots (deleted-question review) · attempted flag.
create extension if not exists pgcrypto;

-- ============ 2) push_subscriptions: upsert-এর UPDATE-এর জন্য policy + grant ============
drop policy if exists push_subscriptions_own_update on public.push_subscriptions;
create policy push_subscriptions_own_update on public.push_subscriptions
  for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- ============ 3) start_exam: জমা হওয়া exam আবার দেওয়া যাবে না; অসমাপ্ত attempt resume ============
create or replace function public.start_exam(p_exam_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare e public.exams%rowtype; attempt public.exam_attempts%rowtype; now_at timestamptz := clock_timestamp();
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into e from public.exams where id=p_exam_id and is_published=true;
  if not found then raise exception 'পরীক্ষাটি পাওয়া যায়নি বা প্রকাশিত নয়'; end if;
  if e.start_at is not null and now_at < e.start_at then raise exception 'পরীক্ষা এখনো শুরু হয়নি'; end if;
  if e.end_at is not null and now_at >= e.end_at then raise exception 'পরীক্ষার সময় শেষ'; end if;
  -- জমা হওয়া attempt থাকলে এই পরীক্ষা আর দেওয়া যাবে না (retake বন্ধ)।
  select * into attempt from public.exam_attempts
    where exam_id=e.id and user_id=auth.uid() and submitted_at is not null
    order by submitted_at desc limit 1;
  if found then raise exception 'এই পরীক্ষা ইতিমধ্যে দেওয়া হয়েছে।'; end if;
  -- জমা হয়নি এমন attempt থাকলে সেটাই resume হবে — নতুন attempt তৈরি হবে না।
  select * into attempt from public.exam_attempts
    where exam_id=e.id and user_id=auth.uid() and submitted_at is null
    order by started_at desc limit 1;
  if found then
    if now_at > attempt.ends_at then raise exception 'এই পরীক্ষার সময় শেষ। আগের attempt জমা হয়নি।'; end if;
    return jsonb_build_object('attempt_id',attempt.id,'started_at',attempt.started_at,'ends_at',attempt.ends_at,
      'server_now',now_at,'exam_id',e.id,'name',e.name,'minutes',e.minutes,'marks_per_question',e.marks_per_question,
      'negative_mark',e.negative_mark,'allow_review',e.allow_review);
  end if;
  insert into public.exam_attempts(exam_id,user_id,started_at,ends_at)
  values(e.id,auth.uid(),now_at,least(now_at + make_interval(mins => e.minutes), coalesce(e.end_at,'infinity'::timestamptz)))
  returning * into attempt;
  return jsonb_build_object('attempt_id',attempt.id,'started_at',attempt.started_at,'ends_at',attempt.ends_at,
    'server_now',now_at,'exam_id',e.id,'name',e.name,'minutes',e.minutes,'marks_per_question',e.marks_per_question,
    'negative_mark',e.negative_mark,'allow_review',e.allow_review);
end $$;
grant execute on function public.start_exam(uuid) to authenticated;

-- get_student_exams: attempted flag — জমা হওয়া exam-এর বোতামে "Completed" দেখাবে।
drop function if exists public.get_student_exams();
create or replace function public.get_student_exams()
returns table(id uuid, name text, subject text, minutes integer, start_at timestamptz, end_at timestamptz,
              marks_per_question numeric, negative_mark numeric, question_count bigint, attempted boolean)
language sql security definer set search_path=public as $$
  select e.id,e.name,e.subject,e.minutes,e.start_at,e.end_at,e.marks_per_question,e.negative_mark,
         count(eq.question_id) as question_count,
         exists(select 1 from public.exam_attempts a
                where a.exam_id=e.id and a.user_id=auth.uid() and a.submitted_at is not null) as attempted
  from public.exams e left join public.exam_questions eq on eq.exam_id=e.id
  where e.is_published = true and auth.uid() is not null
  group by e.id order by e.created_at desc;
$$;
grant execute on function public.get_student_exams() to authenticated;

-- get_attempt_questions: আগেই Save হওয়া উত্তরসহ ফেরত দেয় (resume-এ উত্তর বদলানো যাবে না)।
create or replace function public.get_attempt_questions(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.exam_attempts%rowtype; e public.exams%rowtype; out_json jsonb;
begin
  select * into a from public.exam_attempts where id=p_attempt_id and user_id=auth.uid();
  if not found or a.submitted_at is not null then raise exception 'পরীক্ষার attempt পাওয়া যায়নি বা ইতিমধ্যে জমা হয়েছে'; end if;
  select * into e from public.exams where id=a.exam_id;
  if clock_timestamp() > a.ends_at then raise exception 'পরীক্ষার সময় শেষ'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.display_order),'[]'::jsonb) into out_json from (
    select q.id,q.text,q.option_a,q.option_b,q.option_c,q.option_d,q.subject,q.chapter,q.difficulty,
      aa.selected as saved_selected,
      row_number() over(order by case when e.randomize_questions then random() else eq.sort_order::double precision end) display_order
    from public.exam_questions eq join public.questions q on q.id=eq.question_id
    left join public.exam_attempt_answers aa on aa.attempt_id=a.id and aa.question_id=q.id
    where eq.exam_id=a.exam_id
  ) x;
  return out_json;
end $$;
grant execute on function public.get_attempt_questions(uuid) to authenticated;

-- ============ 4) end_at null হলে review খুলবে; practice sealing শুধু live exam-এর জন্য ============
create or replace function public.get_result_review(p_result_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare r public.results%rowtype; e public.exams%rowtype; out_json jsonb;
begin
  select * into r from public.results where id=p_result_id and (user_id=auth.uid() or public.is_admin());
  if not found then raise exception 'Result পাওয়া যায়নি'; end if;
  if r.exam_id is not null then
    select * into e from public.exams where id=r.exam_id;
    -- end_at না থাকলে (নির্ধারিত শেষ সময় নেই) result জমা হওয়ার পরেই review খোলে।
    if e.end_at is not null and clock_timestamp() < e.end_at then raise exception 'নির্ধারিত Exam End date/time-এর আগে Answer Key দেখা যাবে না'; end if;
  end if;
  -- Snapshot থাকলে সেখান থেকেই review (প্রশ্ন মুছে গেলেও review অক্ষত);
  -- পুরনো row-তে snapshot না থাকলে questions table থেকে নেওয়া হয়।
  select coalesce(jsonb_agg(
    case
      when a.value ? 'text' then jsonb_build_object(
        'question_id', a.value->>'question_id', 'text', a.value->>'text',
        'option_a', a.value->>'option_a', 'option_b', a.value->>'option_b',
        'option_c', a.value->>'option_c', 'option_d', a.value->>'option_d',
        'answer', (a.value->>'answer')::integer, 'explanation', a.value->>'explanation',
        'subject', a.value->>'subject', 'selected', (a.value->>'selected')::integer)
      when q.id is not null then jsonb_build_object(
        'question_id', q.id, 'text', q.text,
        'option_a', q.option_a, 'option_b', q.option_b,
        'option_c', q.option_c, 'option_d', q.option_d,
        'answer', q.answer, 'explanation', q.explanation,
        'subject', q.subject, 'selected', (a.value->>'selected')::integer)
      else jsonb_build_object(
        'question_id', a.value->>'question_id', 'text', 'এই প্রশ্নটি মুছে ফেলা হয়েছে।',
        'option_a', '', 'option_b', '', 'option_c', '', 'option_d', '',
        'answer', null, 'explanation', '', 'subject', '', 'selected', (a.value->>'selected')::integer)
    end order by a.ord), '[]'::jsonb) into out_json
  from jsonb_array_elements(coalesce(r.answers,'[]'::jsonb)) with ordinality a(value,ord)
  left join public.questions q on q.id=(a.value->>'question_id')::uuid;
  return jsonb_build_object('result_id',r.id,'title',r.title,'score',r.score,'total',r.total,'answers',out_json,'by_subject',r.by_subject,'created_at',r.created_at);
end $$;
grant execute on function public.get_result_review(uuid) to authenticated;

-- get_practice_questions: pagination (p_offset) + sealing শুধু published ও ভবিষ্যৎ end_at-ওয়ালা exam-এর জন্য।
drop function if exists public.get_practice_questions(text, text, text, integer);
create or replace function public.get_practice_questions(
  p_subject text default null, p_chapter text default null, p_difficulty text default null,
  p_limit integer default 100, p_offset integer default 0
) returns jsonb language plpgsql security definer set search_path=public as $$
declare out_json jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) into out_json from (
    select q.id,q.text,q.option_a,q.option_b,q.option_c,q.option_d,q.answer,q.explanation,q.subject,q.chapter,q.difficulty,q.tag
    from public.questions q
    where (p_subject is null or q.subject=p_subject)
      and (p_chapter is null or q.chapter=p_chapter)
      and (p_difficulty is null or q.difficulty=p_difficulty)
      and not exists(select 1 from public.exam_questions eq join public.exams e on e.id=eq.exam_id
        where eq.question_id=q.id and e.is_published=true and e.end_at is not null and clock_timestamp()<e.end_at)
    order by q.created_at desc
    limit greatest(1, least(coalesce(p_limit,100),500))
    offset greatest(0, coalesce(p_offset,0))
  ) x;
  return out_json;
end $$;
grant execute on function public.get_practice_questions(text,text,text,integer,integer) to authenticated;

-- ============ 10) Saved questions: exam-এর প্রশ্নও দেখাবে (sealed হলে Answer Key ছাড়া) ============
create or replace function public.get_bookmarked_questions()
returns jsonb language plpgsql security definer set search_path=public as $$
declare out_json jsonb;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select coalesce(jsonb_agg(to_jsonb(x) order by x.saved_at desc), '[]'::jsonb) into out_json from (
    select q.id, q.text, q.option_a, q.option_b, q.option_c, q.option_d,
      case when sealed then null else q.answer end as answer,
      case when sealed then null else q.explanation end as explanation,
      q.subject, q.chapter, q.difficulty, sealed, b.created_at as saved_at
    from public.bookmarks b join public.questions q on q.id = b.question_id
    cross join lateral (
      select exists(select 1 from public.exam_questions eq join public.exams e on e.id = eq.exam_id
        where eq.question_id = q.id and e.is_published = true and e.end_at is not null and clock_timestamp() < e.end_at) as sealed
    ) s
    where b.user_id = auth.uid()
  ) x;
  return out_json;
end $$;
grant execute on function public.get_bookmarked_questions() to authenticated;

-- ============ 18) Submit-এর সময় প্রশ্নের snapshot results.answers-এ রাখা ============
create or replace function public.submit_exam(p_attempt_id uuid)
returns jsonb language plpgsql security definer set search_path=public as $$
declare a public.exam_attempts%rowtype; e public.exams%rowtype; total_n integer; score_n numeric(10,2):=0;
  correct_n integer:=0; subject_stats jsonb:='{}'::jsonb; answer_rows jsonb; item record; selected_n integer;
  result_row public.results%rowtype; now_at timestamptz:=clock_timestamp();
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  select * into a from public.exam_attempts where id=p_attempt_id and user_id=auth.uid() for update;
  if not found or a.submitted_at is not null then raise exception 'এই পরীক্ষা ইতিমধ্যে জমা হয়েছে বা পাওয়া যায়নি'; end if;
  select * into e from public.exams where id=a.exam_id;
  select count(*) into total_n from public.exam_questions where exam_id=e.id;
  if total_n<1 then raise exception 'এই পরীক্ষায় কোনো প্রশ্ন নেই'; end if;
  for item in select q.id,q.answer,q.subject,aa.selected from public.exam_questions eq join public.questions q on q.id=eq.question_id
    left join public.exam_attempt_answers aa on aa.attempt_id=a.id and aa.question_id=q.id where eq.exam_id=e.id loop
    selected_n:=item.selected;
    if selected_n=item.answer then correct_n:=correct_n+1;score_n:=score_n+e.marks_per_question;
    elsif selected_n is not null then score_n:=score_n-e.negative_mark;end if;
    subject_stats:=jsonb_set(subject_stats,array[item.subject],coalesce(subject_stats->item.subject,'{"correct":0,"total":0,"score":0}'::jsonb)||
      jsonb_build_object('correct',coalesce((subject_stats->item.subject->>'correct')::int,0)+case when selected_n=item.answer then 1 else 0 end,
      'total',coalesce((subject_stats->item.subject->>'total')::int,0)+1,
      'score',coalesce((subject_stats->item.subject->>'score')::numeric,0)+case when selected_n=item.answer then e.marks_per_question when selected_n is not null then -e.negative_mark else 0 end),true);
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object(
    'question_id', q.id, 'selected', aa.selected,
    'text', q.text, 'option_a', q.option_a, 'option_b', q.option_b, 'option_c', q.option_c, 'option_d', q.option_d,
    'answer', q.answer, 'explanation', q.explanation, 'subject', q.subject
  ) order by eq.sort_order), '[]'::jsonb)
  into answer_rows
  from public.exam_questions eq
  join public.questions q on q.id = eq.question_id
  left join public.exam_attempt_answers aa on aa.attempt_id=a.id and aa.question_id=eq.question_id
  where eq.exam_id=e.id;
  insert into public.results(user_id,exam_id,title,score,total,question_count,by_subject,answers,attempt_id)
  values(auth.uid(),e.id,e.name,greatest(0,round(score_n,2)),total_n*e.marks_per_question,total_n,subject_stats,answer_rows,a.id)
  returning * into result_row;
  update public.exam_attempts set submitted_at=now_at,result_id=result_row.id where id=a.id;
  return jsonb_build_object('id',result_row.id,'title',result_row.title,'score',result_row.score,'total',result_row.total,
    'question_count',result_row.question_count,'by_subject',result_row.by_subject,'created_at',result_row.created_at,
    'percentage',round((result_row.score::numeric/nullif(result_row.total,0))*100,2));
end $$;
grant execute on function public.submit_exam(uuid) to authenticated;

-- submit_practice: sealing শর্ত ঠিক করা + snapshot সহ answers।
create or replace function public.submit_practice(p_answers jsonb, p_title text default 'Practice')
returns jsonb language plpgsql security definer set search_path=public as $$
declare total_n integer; score_n integer:=0; by_sub jsonb:='{}'::jsonb; item record; sel integer; out_result jsonb; distinct_n integer;
begin
  if auth.uid() is null then raise exception 'Authentication required'; end if;
  if p_answers is null or jsonb_typeof(p_answers)<>'array' then raise exception 'Invalid answers'; end if;
  select count(*),count(distinct value->>'question_id') into total_n,distinct_n from jsonb_array_elements(p_answers);
  if total_n<1 or total_n<>distinct_n then raise exception 'প্রশ্নের তালিকা খালি বা duplicate'; end if;
  for item in select q.id,q.answer,q.subject,x.value->>'selected' selected from jsonb_array_elements(p_answers) x(value)
    join public.questions q on q.id=(x.value->>'question_id')::uuid
    where not exists(select 1 from public.exam_questions eq join public.exams e on e.id=eq.exam_id
      where eq.question_id=q.id and e.is_published=true and e.end_at is not null and clock_timestamp()<e.end_at) loop
    sel:=nullif(item.selected,'')::integer;
    if sel is not null and (sel<0 or sel>3) then raise exception 'Invalid selected option'; end if;
    if sel=item.answer then score_n:=score_n+1; end if;
    by_sub:=jsonb_set(by_sub,array[item.subject],coalesce(by_sub->item.subject,'{"correct":0,"total":0}'::jsonb)||
      jsonb_build_object('correct',coalesce((by_sub->item.subject->>'correct')::int,0)+case when sel=item.answer then 1 else 0 end,
      'total',coalesce((by_sub->item.subject->>'total')::int,0)+1),true);
  end loop;
  if (select count(*) from jsonb_array_elements(p_answers) x(value) join public.questions q on q.id=(x.value->>'question_id')::uuid
    where not exists(select 1 from public.exam_questions eq join public.exams e on e.id=eq.exam_id
      where eq.question_id=q.id and e.is_published=true and e.end_at is not null and clock_timestamp()<e.end_at))<>total_n then
    raise exception 'Exam-এর প্রশ্ন Practice result-এ ব্যবহার করা যাবে না'; end if;
  insert into public.results(user_id,title,score,total,question_count,by_subject,answers)
  values(auth.uid(),coalesce(nullif(p_title,''),'Practice'),score_n,total_n,total_n,by_sub,
    (select coalesce(jsonb_agg(jsonb_build_object(
      'question_id', q.id, 'selected', nullif(x.value->>'selected','')::integer,
      'text', q.text, 'option_a', q.option_a, 'option_b', q.option_b, 'option_c', q.option_c, 'option_d', q.option_d,
      'answer', q.answer, 'explanation', q.explanation, 'subject', q.subject
    )), '[]'::jsonb)
    from jsonb_array_elements(p_answers) x(value)
    join public.questions q on q.id = (x.value->>'question_id')::uuid))
  returning jsonb_build_object('id',id,'title',title,'score',score,'total',total,'question_count',question_count,'by_subject',by_subject,'created_at',created_at) into out_result;
  return out_result;
end $$;
grant execute on function public.submit_practice(jsonb,text) to authenticated;

-- ============ 6+7) Ranking snapshot: শুধু rank বদলালে, শুধু নিজের জন্য; পুরনো snapshot পরিষ্কার ============
create or replace function public.get_student_dashboard()
returns jsonb language plpgsql security definer set search_path=public as $$
declare me_id uuid:=auth.uid(); mine jsonb; board jsonb; old_rank bigint; new_rank bigint;
begin
  if me_id is null then raise exception 'Authentication required'; end if;
  select rank_no into old_rank from public.ranking_snapshots where user_id=me_id order by snapshot_at desc, id desc limit 1;
  with per_exam as (
    select user_id,exam_id,max(score) best_score,max(total) max_score
    from public.results where exam_id is not null group by user_id,exam_id
  ), totals as (
    select p.id,p.username,p.first_name,p.last_name,coalesce(sum(pe.best_score),0)::numeric total_score,
      count(pe.exam_id)::integer tests,coalesce(sum(pe.max_score),0)::numeric total_questions,
      coalesce(avg(case when pe.max_score>0 then pe.best_score/pe.max_score*100 end),0)::numeric avg_percent
    from public.profiles p left join per_exam pe on pe.user_id=p.id where p.role='student' group by p.id
  ), ranked as (select *,rank() over(order by total_score desc) rank_no,count(*) over() student_count from totals)
  select to_jsonb(x),x.rank_no into mine,new_rank from ranked x where id=me_id;
  if mine is null then raise exception 'Student profile পাওয়া যায়নি'; end if;
  mine:=mine||jsonb_build_object('rank_change',case when old_rank is null then 0 else old_rank-new_rank end,'previous_rank',old_rank);
  with per_exam as (
    select user_id,exam_id,max(score) best_score,max(total) max_score
    from public.results where exam_id is not null group by user_id,exam_id
  ), totals as (
    select p.id,p.username,p.first_name,p.last_name,coalesce(sum(pe.best_score),0)::numeric total_score,
      count(pe.exam_id)::integer tests,coalesce(avg(case when pe.max_score>0 then pe.best_score/pe.max_score*100 end),0)::numeric avg_percent
    from public.profiles p left join per_exam pe on pe.user_id=p.id where p.role='student' group by p.id
  ), ranked as (select *,rank() over(order by total_score desc) rank_no from totals)
  select coalesce(jsonb_agg(to_jsonb(x) order by rank_no,total_score desc),'[]'::jsonb) into board
  from (select * from ranked order by rank_no,total_score desc limit 100) x;
  -- Snapshot শুধু তখনই, যখন rank আসলেই বদলেছে — প্রতিটা dashboard load-এ নয়।
  if old_rank is null or old_rank <> new_rank then
    insert into public.ranking_snapshots(user_id,rank_no) values(me_id,new_rank);
  end if;
  -- নিজের পুরনো snapshot মুছে শুধু সর্বশেষটা রাখা।
  delete from public.ranking_snapshots
  where user_id=me_id and id not in (select max(id) from public.ranking_snapshots where user_id=me_id);
  return jsonb_build_object('me',mine,'leaderboard',board);
end $$;
grant execute on function public.get_student_dashboard() to authenticated;

-- একবারের পরিষ্কার: প্রত্যেক student-এর শুধু সর্বশেষ snapshot থাকবে।
delete from public.ranking_snapshots
where id not in (select max(id) from public.ranking_snapshots group by user_id);
