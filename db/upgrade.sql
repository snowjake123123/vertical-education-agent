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

-- ===========================================================================
-- B5 体验与 AI
-- ===========================================================================
-- 多孩绑定与切换：家长记录当前选中的孩子
alter table app_user add column if not exists active_student_id uuid references student(id) on delete set null;

-- 定时简报真实执行记录（每次定时/手动运行一条，逐用户记录成功/失败）
create table if not exists digest_run (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid references org(id) on delete cascade,
  trigger     text not null default 'manual'
              constraint digest_run_trigger_ck check (trigger in ('manual', 'schedule', 'retry')),
  status      text not null default 'running'
              constraint digest_run_status_ck check (status in ('running', 'success', 'partial', 'failed')),
  users       integer not null default 0,
  sent        integer not null default 0,
  skipped     integer not null default 0,
  failed      integer not null default 0,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  detail      jsonb not null default '[]'::jsonb
);
create index if not exists digest_run_org_time_idx on digest_run (org_id, started_at desc);

-- 简报订阅：默认订阅，可关闭或改渠道（企微未配置时如实标注 simulated）
create table if not exists digest_subscription (
  user_id    uuid primary key references app_user(id) on delete cascade,
  org_id     uuid not null references org(id) on delete cascade,
  enabled    boolean not null default true,
  channel    text not null default 'in_app'
             constraint digest_subscription_channel_ck check (channel in ('in_app', 'wecom')),
  updated_at timestamptz not null default now()
);

-- 转班历史：毛利按缴费时的班级归属，转班后可追溯
create table if not exists student_class_history (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references org(id) on delete cascade,
  student_id          uuid not null references student(id) on delete cascade,
  class_group_id      uuid references class_group(id) on delete set null,
  started_at          timestamptz not null default now(),
  ended_at            timestamptz,
  reason              text,
  created_by          uuid references app_user(id) on delete set null
);
create index if not exists student_class_history_student_idx on student_class_history (student_id, started_at desc);
create unique index if not exists student_class_history_open_uq on student_class_history (student_id) where ended_at is null;

-- 存量学员补一条当前班级归属，保证首次转班前后的历史可追溯（幂等）
insert into student_class_history (org_id, student_id, class_group_id, started_at)
select s.org_id, s.id, s.class_group_id, coalesce(s.enrolled_at::timestamptz, s.created_at)
from student s
where s.class_group_id is not null
  and not exists (
    select 1 from student_class_history h where h.student_id = s.id and h.ended_at is null
  );

-- 补课独立排期：老师与教室直接记在补课记录上，不与常规班级课次混排
alter table makeup_lesson add column if not exists teacher_id uuid references app_user(id) on delete set null;
alter table makeup_lesson add column if not exists room text;

-- 缴费班级快照：历史毛利按收款时的班级归属，不被后续转班改写
alter table payment add column if not exists class_group_id uuid references class_group(id) on delete set null;
create index if not exists payment_class_group_idx on payment (org_id, class_group_id, paid_at);
update payment p set class_group_id = s.class_group_id
  from student s where p.student_id = s.id and p.class_group_id is null and s.class_group_id is not null;

insert into schema_migration (version) values ('0008_b5_experience_ai') on conflict do nothing;

-- ===========================================================================
-- B6 收费增值
-- ===========================================================================
create table if not exists wallet (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  student_id uuid not null references student(id) on delete cascade,
  balance    numeric(12, 2) not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now(),
  constraint wallet_student_uq unique (student_id)
);

create table if not exists wallet_txn (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  wallet_id     uuid not null references wallet(id) on delete cascade,
  student_id    uuid not null references student(id) on delete cascade,
  direction     text not null constraint wallet_txn_direction_ck check (direction in ('credit', 'debit')),
  type          text not null constraint wallet_txn_type_ck check (type in ('topup', 'bill', 'refund', 'adjust')),
  amount        numeric(12, 2) not null check (amount > 0),
  balance_after numeric(12, 2) not null,
  bill_id       uuid references finance_bill(id) on delete set null,
  payment_id    uuid references payment(id) on delete set null,
  note          text,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists wallet_txn_student_idx on wallet_txn (org_id, student_id, created_at desc);

create table if not exists coupon (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  code        text not null,
  name        text not null,
  kind        text not null constraint coupon_kind_ck check (kind in ('amount', 'percent')),
  value       numeric(12, 2) not null check (value > 0),
  min_amount  numeric(12, 2) not null default 0,
  total       integer not null default 100 check (total >= 0),
  issued      integer not null default 0,
  used        integer not null default 0,
  valid_from  date not null default current_date,
  valid_to    date not null default (current_date + 90),
  status      text not null default 'active' constraint coupon_status_ck check (status in ('active', 'disabled')),
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now(),
  constraint coupon_org_code_uq unique (org_id, code)
);

create table if not exists coupon_issue (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  coupon_id  uuid not null references coupon(id) on delete cascade,
  student_id uuid not null references student(id) on delete cascade,
  status     text not null default 'unused' constraint coupon_issue_status_ck check (status in ('unused', 'used', 'expired')),
  bill_id    uuid references finance_bill(id) on delete set null,
  used_at    timestamptz,
  created_at timestamptz not null default now(),
  constraint coupon_issue_uq unique (coupon_id, student_id)
);
create index if not exists coupon_issue_student_idx on coupon_issue (org_id, student_id, status);

create table if not exists sms_log (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  phone      text not null,
  template   text not null,
  content    text not null,
  provider   text not null default 'unconfigured',
  status     text not null default 'simulated'
             constraint sms_log_status_ck check (status in ('simulated', 'sent', 'failed')),
  error      text,
  created_at timestamptz not null default now()
);
create index if not exists sms_log_org_time_idx on sms_log (org_id, created_at desc);

create table if not exists reminder_run (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  kind       text not null constraint reminder_run_kind_ck check (kind in ('class', 'arrears')),
  sent       integer not null default 0,
  skipped    integer not null default 0,
  failed     integer not null default 0,
  detail     jsonb not null default '[]'::jsonb,
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now()
);

insert into schema_migration (version) values ('0009_b6_billing') on conflict do nothing;
