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
