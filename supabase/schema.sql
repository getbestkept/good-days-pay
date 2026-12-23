-- Good Day's Pay: every row belongs to one signed-in user, and only that user can see or change it.
do $$
declare t text;
begin
  foreach t in array array['clients','entries','invoices','settings'] loop
    execute format($f$
      create table public.%1$I (
        user_id uuid not null default auth.uid() references auth.users(id),
        id text not null check (length(id) between 1 and 64),
        data jsonb not null check (jsonb_typeof(data) = 'object'),
        updated_at timestamptz not null default now(),
        primary key (user_id, id)
      );
      alter table public.%1$I enable row level security;
      revoke all on public.%1$I from anon, authenticated;
      grant select, insert, update, delete on public.%1$I to authenticated;
      create policy "owner only" on public.%1$I for all to authenticated
        using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
    $f$, t);
  end loop;
end $$;

-- Invoice PDFs that are sent as a link. Anyone with the long random address can open that one file; only the owner can add, list or delete.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('invoices', 'invoices', true, 5242880, array['application/pdf']);
create policy "own invoice files: add" on storage.objects for insert to authenticated
  with check (bucket_id = 'invoices' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own invoice files: see" on storage.objects for select to authenticated
  using (bucket_id = 'invoices' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own invoice files: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'invoices' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Supabase's automatic row-security helper runs from a database trigger; nobody needs to call it through the API.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

-- Expenses: the same shape and the same rule as the tables above.
create table public.expenses (
  user_id uuid not null default auth.uid() references auth.users(id),
  id text not null check (length(id) between 1 and 64),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);
alter table public.expenses enable row level security;
revoke all on public.expenses from anon, authenticated;
grant select, insert, update, delete on public.expenses to authenticated;
create policy "owner only" on public.expenses for all to authenticated
  using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

-- Receipt photos and PDFs. Private: only the owner can open them, through short-lived links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg','application/pdf']);
create policy "own receipts: add" on storage.objects for insert to authenticated
  with check (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own receipts: see" on storage.objects for select to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own receipts: delete" on storage.objects for delete to authenticated
  using (bucket_id = 'receipts' and (storage.foldername(name))[1] = (select auth.uid())::text);

-- Invoice opens, phone notifications and payment reminders: see migrations/ for the full definitions, and functions/hub for the server.
