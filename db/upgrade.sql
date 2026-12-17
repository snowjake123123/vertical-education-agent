-- 幂等增量升级：每次启动执行，保证已有库也能拿到新表/新列
create table if not exists plan_campus_price (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  plan_id    uuid not null references charge_plan(id) on delete cascade,
  campus_id  uuid not null references campus(id) on delete cascade,
  price      numeric(12, 2) not null,
  note       text,
  updated_at timestamptz not null default now(),
  constraint plan_campus_price_uq unique (plan_id, campus_id)
);
create index if not exists plan_campus_price_org_idx on plan_campus_price (org_id, campus_id);

create table if not exists webhook_echo_log (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid,
  event      text,
  payload    jsonb not null default '{}'::jsonb,
  signature  text,
  created_at timestamptz not null default now()
);

insert into schema_migration (version) values ('0005_group_pricing_open_platform') on conflict do nothing;

-- ===========================================================================
-- B1 九个 P0 闭环
-- ===========================================================================
alter table trial drop constraint if exists trial_status_ck;
alter table trial add constraint trial_status_ck
  check (status in ('booked', 'confirmed', 'attended', 'no_show', 'cancelled', 'converted'));

alter table enrollment_order add column if not exists contract_id uuid references student_contract(id) on delete set null;
alter table student_contract add column if not exists order_id uuid references enrollment_order(id) on delete set null;
alter table student_contract add column if not exists source text;
create index if not exists student_contract_order_idx on student_contract (order_id);

insert into schema_migration (version) values ('0006_b1_p0_closure') on conflict do nothing;

alter table approval_request add column if not exists note text;
alter table approval_request drop constraint if exists approval_type_ck;
alter table approval_request add constraint approval_type_ck
  check (rtype in ('refund', 'discount', 'transfer', 'price_adjust'));
