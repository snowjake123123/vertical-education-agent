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

-- ===========================================================================
-- B4 财务与运营一致性
-- ===========================================================================
create table if not exists referral_reward (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  referral_id uuid not null references referral(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  amount      numeric(12, 2) not null check (amount > 0),
  status      text not null default 'pending'
              constraint referral_reward_status_ck check (status in ('pending', 'offset', 'paid')),
  bill_id     uuid references finance_bill(id) on delete set null,
  payment_id  uuid references payment(id) on delete set null,
  note        text,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now(),
  settled_at  timestamptz,
  constraint referral_reward_referral_uq unique (referral_id)
);

alter table finance_bill drop constraint if exists finance_bill_status_ck;
alter table finance_bill add constraint finance_bill_status_ck
  check (status in ('unpaid', 'partial', 'paid', 'refunded', 'cancelled'));

alter table lead_followup add column if not exists content_raw text;
alter table notification drop constraint if exists notification_kind_ck;
alter table notification add constraint notification_kind_ck
  check (kind in ('digest', 'task_assigned', 'trial_reminder', 'contract_expiry', 'finance_reminder',
                  'homework', 'assessment', 'message', 'arrival', 'growth', 'system',
                  'referral', 'makeup', 'withdrawal', 'schedule'));

insert into schema_migration (version) values ('0007_b4_consistency') on conflict do nothing;
