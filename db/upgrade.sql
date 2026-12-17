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

-- 学员成长影集（M12-10）：一个学员可有多本影集，token 用于公开分享
create table if not exists student_album (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  student_id uuid not null references student(id) on delete cascade,
  title      text not null default '成长影集',
  token      text not null unique,
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists student_album_org_student_idx on student_album (org_id, student_id, created_at desc);

create table if not exists student_album_item (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  album_id   uuid not null references student_album(id) on delete cascade,
  url        text not null,
  caption    text,
  sort_no    integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists student_album_item_album_idx on student_album_item (album_id, sort_no);

-- 在线收款（M7-08）：支付意图 + 渠道回执；未配置商户号时走 sandbox 边界
create table if not exists payment_intent (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  student_id   uuid not null references student(id) on delete cascade,
  order_id     uuid references enrollment_order(id) on delete set null,
  bill_id      uuid references finance_bill(id) on delete set null,
  provider     text not null default 'wechat',
  out_trade_no text not null unique,
  amount       numeric(12, 2) not null,
  status       text not null default 'pending'
               constraint payment_intent_status_ck check (status in ('pending', 'paid', 'closed', 'failed')),
  code_url     text,
  mode         text not null default 'sandbox',
  paid_at      timestamptz,
  created_by   uuid references app_user(id) on delete set null,
  created_at   timestamptz not null default now()
);
create index if not exists payment_intent_org_idx on payment_intent (org_id, status, created_at desc);

-- 第三方教学平台回写（M11-05）：课次外部直播/回放入口
alter table class_schedule add column if not exists external_url text;
-- 微信服务通知（M13-07）需要 openid；未配置时仍只落 simulated 日志
alter table app_user add column if not exists wechat_openid text;

-- 报表模板（M9-05）：定时把招生周报推送给指定人
create table if not exists report_template (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  name       text not null,
  metrics    jsonb not null default '["leads","trials","conversions","revenue"]'::jsonb,
  recipients jsonb not null default '[]'::jsonb,
  period     text not null default 'week',
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists report_template_org_idx on report_template (org_id, created_at desc);

insert into schema_migration (version) values ('0005_group_pricing_open_platform') on conflict do nothing;
insert into schema_migration (version) values ('0006_parity_album_payment') on conflict do nothing;
insert into schema_migration (version) values ('0007_report_template') on conflict do nothing;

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

-- ===========================================================================
-- B7 教学与物资
-- ===========================================================================
alter table arrival_event drop constraint if exists arrival_source_ck;
alter table arrival_event add constraint arrival_source_ck check (source in ('self', 'qr', 'face', 'gate'));

-- 拍照/人脸点名：识别结果先落记录，老师确认后才写入考勤（算法为外部依赖）
create table if not exists attendance_photo (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  schedule_id uuid not null references class_schedule(id) on delete cascade,
  student_id  uuid references student(id) on delete set null,
  method      text not null default 'photo' constraint attendance_photo_method_ck check (method in ('photo', 'face')),
  confidence  numeric(5, 4),
  provider    text not null default 'unconfigured',
  status      text not null default 'pending' constraint attendance_photo_status_ck check (status in ('pending', 'confirmed', 'rejected')),
  image_ref   text,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index if not exists attendance_photo_schedule_idx on attendance_photo (org_id, schedule_id, status);

-- 闸机设备与回调（签名校验 + event_id 幂等）
create table if not exists gate_device (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  device_id  text not null,
  name       text not null,
  secret     text not null,
  status     text not null default 'active' constraint gate_device_status_ck check (status in ('active', 'disabled')),
  created_at timestamptz not null default now(),
  constraint gate_device_uq unique (org_id, device_id)
);

create table if not exists gate_event (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  device_id   text not null,
  event_id    text not null,
  event       text not null,
  student_id  uuid references student(id) on delete set null,
  schedule_id uuid references class_schedule(id) on delete set null,
  payload     jsonb not null default '{}'::jsonb,
  status      text not null default 'accepted' constraint gate_event_status_ck check (status in ('accepted', 'duplicate', 'rejected')),
  error       text,
  created_at  timestamptz not null default now(),
  constraint gate_event_uq unique (device_id, event_id)
);

-- 教材库存与采购
create table if not exists textbook (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  name       text not null,
  sku        text not null,
  stock      integer not null default 0 check (stock >= 0),
  unit_cost  numeric(12, 2) not null default 0,
  price      numeric(12, 2) not null default 0,
  status     text not null default 'active' constraint textbook_status_ck check (status in ('active', 'disabled')),
  updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  constraint textbook_org_sku_uq unique (org_id, sku)
);

create table if not exists textbook_purchase (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  textbook_id uuid not null references textbook(id) on delete cascade,
  qty         integer not null check (qty > 0),
  unit_cost   numeric(12, 2) not null check (unit_cost >= 0),
  total       numeric(12, 2) not null,
  supplier    text,
  purchased_at timestamptz not null default now(),
  created_by  uuid references app_user(id) on delete set null
);
create index if not exists textbook_purchase_org_time_idx on textbook_purchase (org_id, purchased_at desc);

-- 积分体系
create table if not exists points_account (
  student_id uuid primary key references student(id) on delete cascade,
  org_id     uuid not null references org(id) on delete cascade,
  balance    integer not null default 0 check (balance >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists points_txn (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  student_id    uuid not null references student(id) on delete cascade,
  direction     text not null constraint points_txn_direction_ck check (direction in ('earn', 'redeem')),
  points        integer not null check (points > 0),
  balance_after integer not null check (balance_after >= 0),
  reason        text not null,
  ref           text,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists points_txn_student_idx on points_txn (org_id, student_id, created_at desc);

-- 在线商城 / 选课 / 选座（支付通道为 sandbox）
create table if not exists shop_item (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  name        text not null,
  kind        text not null default 'goods' constraint shop_item_kind_ck check (kind in ('course', 'goods', 'ticket')),
  price       numeric(12, 2) not null check (price >= 0),
  stock       integer not null default 0 check (stock >= 0),
  description text,
  status      text not null default 'active' constraint shop_item_status_ck check (status in ('active', 'disabled')),
  created_at  timestamptz not null default now()
);

create table if not exists shop_session (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  title      text not null,
  start_at   timestamptz not null,
  end_at     timestamptz,
  room       text,
  capacity   integer not null default 20 check (capacity > 0),
  status     text not null default 'open' constraint shop_session_status_ck check (status in ('open', 'closed')),
  created_at timestamptz not null default now()
);

create table if not exists shop_order (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  student_id      uuid not null references student(id) on delete cascade,
  item_id         uuid not null references shop_item(id) on delete restrict,
  qty             integer not null default 1 check (qty > 0),
  amount          numeric(12, 2) not null check (amount >= 0),
  status          text not null default 'pending'
                  constraint shop_order_status_ck check (status in ('pending', 'paid', 'verified', 'cancelled')),
  channel         text not null default 'sandbox',
  seat_session_id uuid references shop_session(id) on delete set null,
  seat_no         integer,
  refunded        boolean not null default false,
  created_by      uuid references app_user(id) on delete set null,
  created_at      timestamptz not null default now(),
  paid_at         timestamptz,
  verified_at     timestamptz
);
create index if not exists shop_order_org_time_idx on shop_order (org_id, created_at desc);
create unique index if not exists shop_order_seat_uq on shop_order (seat_session_id, seat_no)
  where seat_session_id is not null and seat_no is not null and status <> 'cancelled';

insert into schema_migration (version) values ('0010_b7_teaching_supplies') on conflict do nothing;

-- ===========================================================================
-- B8 生态与合规
-- ===========================================================================
create table if not exists ecosystem_config (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  provider   text not null,
  kind       text not null,
  status     text not null default 'unconfigured'
             constraint ecosystem_config_status_ck check (status in ('configured', 'unconfigured', 'disabled')),
  config     jsonb not null default '{}'::jsonb,
  secret     text,
  updated_at timestamptz not null default now(),
  constraint ecosystem_config_uq unique (org_id, provider)
);

create table if not exists ecosystem_event (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  provider     text not null,
  event_id     text not null,
  event        text not null,
  payload      jsonb not null default '{}'::jsonb,
  status       text not null default 'accepted'
               constraint ecosystem_event_status_ck check (status in ('accepted', 'duplicate', 'unconfigured', 'rejected')),
  error        text,
  created_at   timestamptz not null default now(),
  constraint ecosystem_event_uq unique (provider, event_id)
);
create index if not exists ecosystem_event_org_time_idx on ecosystem_event (org_id, created_at desc);

create table if not exists ecosystem_sync_run (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  provider   text not null,
  status     text not null default 'unconfigured'
             constraint ecosystem_sync_status_ck check (status in ('unconfigured', 'not_implemented', 'success', 'failed', 'running')),
  fetched    integer not null default 0,
  created    integer not null default 0,
  updated    integer not null default 0,
  detail     jsonb not null default '{}'::jsonb,
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now()
);

create table if not exists insurance_policy (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  provider    text not null default 'unconfigured',
  plan        text not null,
  amount      numeric(12, 2) not null default 0,
  policy_no   text,
  external_id text,
  status      text not null default 'draft'
              constraint insurance_policy_status_ck check (status in ('draft', 'submitted', 'active', 'cancelled')),
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists competition_certificate (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  student_id     uuid not null references student(id) on delete cascade,
  competition    text not null,
  level          text,
  rank           text,
  certificate_no text not null,
  external_id    text,
  status         text not null default 'issued'
                 constraint competition_certificate_status_ck check (status in ('issued', 'revoked')),
  issued_at      timestamptz not null default now(),
  created_by     uuid references app_user(id) on delete set null
);

insert into schema_migration (version) values ('0011_b8_ecosystem') on conflict do nothing;
