-- ============================================================================
-- 教育垂直领域对话式业务 Agent —— PostgreSQL 16 全量 DDL
-- 文件：02-schema.sql
-- 用法：
--   createdb vertical_agent
--   psql -d vertical_agent -v ON_ERROR_STOP=1 -f db/schema.sql
-- 说明：
--   1) 所有业务表均带 org_id（租户），索引以 org_id 打头；
--   2) 状态字段使用 text + CHECK，便于后续追加枚举值而不锁表；
--   3) 审计表 append-only，通过触发器禁止 UPDATE/DELETE；
--   4) 脚本在单事务内执行，失败整体回滚。
-- ============================================================================

begin;

create extension if not exists pg_trgm;

-- ---------------------------------------------------------------------------
-- 0. 迁移记录
-- ---------------------------------------------------------------------------
create table if not exists schema_migration (
  version     text primary key,
  applied_at  timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- 1. 租户与组织
-- ---------------------------------------------------------------------------
create table org (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  status      text not null default 'active'
              constraint org_status_ck check (status in ('active', 'suspended')),
  timezone    text not null default 'Asia/Shanghai',
  -- 机构级配置：日报时间、邀约落地页文案、是否开启 AI 接待等
  settings    jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

comment on table org is '机构（租户）。所有业务数据按 org_id 隔离';
comment on column org.settings is '机构配置 JSON，例如 {"digestTime":"08:00","aiReception":true}';

create table campus (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  name        text not null,
  address     text,
  status      text not null default 'active'
              constraint campus_status_ck check (status in ('active', 'closed')),
  created_at  timestamptz not null default now(),
  constraint campus_org_name_uq unique (org_id, name)
);
create index campus_org_idx on campus (org_id);

comment on table campus is '校区。校长/老师的数据作用域通常落在校区';

-- ---------------------------------------------------------------------------
-- 2. 用户、角色、权限
-- ---------------------------------------------------------------------------
create table app_user (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  name          text not null,
  phone         text,
  email         text,
  password_hash text,                       -- 仅管理员 PC 登录使用；演示登录不需要
  avatar_url    text,
  status        text not null default 'active'
                constraint app_user_status_ck check (status in ('active', 'disabled')),
  wecom_userid  text,                       -- 企微 userid，免登录映射用
  wx_openid     text,                       -- 家长小程序 openid
  last_login_at timestamptz,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create unique index app_user_org_phone_uq on app_user (org_id, phone) where phone is not null;
create unique index app_user_org_wecom_uq on app_user (org_id, wecom_userid) where wecom_userid is not null;
create unique index app_user_org_wx_uq on app_user (org_id, wx_openid) where wx_openid is not null;
create index app_user_org_name_idx on app_user (org_id, name);

comment on table app_user is '机构内用户。同一自然人可拥有多个角色（user_role）';

create table app_role (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,         -- admin / principal / consultant / teacher / parent
  name        text not null,
  description text,
  is_system   boolean not null default true,
  created_at  timestamptz not null default now()
);

comment on table app_role is '角色字典（平台内置 5 个），不在界面上增删';

create table permission (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,         -- 例：lead:read
  resource    text not null,                -- lead / trial / student / task / report / member / audit
  action      text not null,                -- read / create / update / assign
  description text,
  constraint permission_code_fmt_ck check (code ~ '^[a-z_]+:[a-z_]+$')
);
create index permission_resource_idx on permission (resource);

comment on table permission is '权限点字典。工具声明所需权限码，服务端据此校验';

create table role_permission (
  role_id       uuid not null references app_role(id) on delete cascade,
  permission_id uuid not null references permission(id) on delete cascade,
  primary key (role_id, permission_id)
);

create table user_role (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  user_id     uuid not null references app_user(id) on delete cascade,
  role_id     uuid not null references app_role(id) on delete restrict,
  -- 数据作用域：org=全机构, campus=指定校区, own=本人负责, class=本人任教班级, self=本人/本人子女
  scope       text not null default 'own'
              constraint user_role_scope_ck check (scope in ('org', 'campus', 'own', 'class', 'self')),
  campus_ids  uuid[] not null default '{}',
  created_at  timestamptz not null default now(),
  constraint user_role_uq unique (user_id, role_id)
);
create index user_role_user_idx on user_role (org_id, user_id);
create index user_role_campus_gin on user_role using gin (campus_ids);

comment on table user_role is '用户-角色-数据作用域。权限 = 角色权限码交集 + 作用域过滤';

-- ---------------------------------------------------------------------------
-- 3. 课程与班级（首版仅支撑试听/学员展示）
-- ---------------------------------------------------------------------------
create table course (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  name         text not null,
  category     text,
  price        numeric(12, 2) not null default 0,
  duration_min integer not null default 60,
  status       text not null default 'active'
               constraint course_status_ck check (status in ('active', 'archived')),
  created_at   timestamptz not null default now(),
  constraint course_org_name_uq unique (org_id, name)
);
create index course_org_idx on course (org_id, status);

create table class_group (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  campus_id      uuid not null references campus(id) on delete restrict,
  course_id      uuid not null references course(id) on delete restrict,
  name           text not null,
  teacher_id     uuid references app_user(id) on delete set null,
  capacity       integer not null default 12,
  enrolled_count integer not null default 0,
  status         text not null default 'active'
                 constraint class_group_status_ck check (status in ('active', 'closed')),
  created_at     timestamptz not null default now(),
  constraint class_group_org_name_uq unique (org_id, name)
);
create index class_group_org_campus_idx on class_group (org_id, campus_id);
create index class_group_teacher_idx on class_group (org_id, teacher_id);

comment on column class_group.teacher_id is '老师数据作用域（scope=class）依赖此字段';

-- 排课：班级的一次具体上课安排
create table class_schedule (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  campus_id      uuid not null references campus(id) on delete restrict,
  class_group_id uuid not null references class_group(id) on delete cascade,
  course_id      uuid not null references course(id) on delete restrict,
  teacher_id     uuid references app_user(id) on delete set null,
  start_at       timestamptz not null,
  end_at         timestamptz not null,
  room           text,
  status         text not null default 'scheduled'
                 constraint class_schedule_status_ck check (status in ('scheduled', 'done', 'cancelled')),
  note           text,
  created_by     uuid references app_user(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint class_schedule_time_ck check (end_at > start_at)
);
create index class_schedule_org_time_idx on class_schedule (org_id, start_at);
create index class_schedule_teacher_time_idx on class_schedule (org_id, teacher_id, start_at);
create index class_schedule_class_idx on class_schedule (class_group_id, start_at);

comment on table class_schedule is '班级排课。老师按 teacher_id 查看本人课表';

-- 学员点评 / 试听反馈（老师填写，可对家长可见）
-- 注意：本表依赖 student / trial，DDL 放在学员表创建之后（见 5. 试听与学员 末尾）


-- ---------------------------------------------------------------------------
-- 4. 线索与画像
-- ---------------------------------------------------------------------------
create table lead (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references org(id) on delete cascade,
  campus_id        uuid not null references campus(id) on delete restrict,
  student_name     text not null,
  parent_name      text,
  parent_phone     text,
  grade            text,
  child_age        integer,
  source           text not null default 'other'
                   constraint lead_source_ck
                   check (source in ('referral', 'wecom', 'walk_in', 'campaign', 'phone', 'other')),
  status           text not null default 'new'
                   constraint lead_status_ck
                   check (status in ('new', 'contacted', 'trial_booked', 'trial_done', 'converted', 'lost')),
  intention_level  text not null default 'medium'
                   constraint lead_intention_ck check (intention_level in ('high', 'medium', 'low')),
  score            integer not null default 0
                   constraint lead_score_ck check (score between 0 and 100),
  owner_user_id    uuid references app_user(id) on delete set null,
  next_action      text,
  next_follow_at   timestamptz,
  tags             text[] not null default '{}',
  remark           text,
  created_by       uuid references app_user(id) on delete set null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index lead_org_campus_status_idx on lead (org_id, campus_id, status);
create index lead_org_owner_status_idx on lead (org_id, owner_user_id, status);
create index lead_org_created_idx on lead (org_id, created_at desc);
create index lead_parent_phone_trgm_idx on lead using gin (parent_phone gin_trgm_ops);
create index lead_student_name_trgm_idx on lead using gin (student_name gin_trgm_ops);
create index lead_tags_gin_idx on lead using gin (tags);

comment on table lead is '招生线索。owner_user_id 是顾问数据作用域（scope=own）的依据';
comment on column lead.parent_phone is '用于模糊检索与去重提示；不建唯一约束（可能同一家长多个孩子）';

create table lead_profile (
  lead_id       uuid primary key references lead(id) on delete cascade,
  org_id        uuid not null references org(id) on delete cascade,
  ai_summary    text,
  intent_score  integer,
  -- 成交意向曲线：[{"date":"2026-12-01","score":55}, ...]
  intent_curve  jsonb not null default '[]'::jsonb,
  -- AI 家长画像：{"persona":"重视性价比","concerns":["距离","师资"],"preferredTime":"周末"} 
  parent_persona jsonb not null default '{}'::jsonb,
  tags          text[] not null default '{}',
  updated_at    timestamptz not null default now()
);
create index lead_profile_org_idx on lead_profile (org_id);

comment on table lead_profile is '线索画像 1:1 扩展表。由 Agent 汇总跟进记录生成，不在对话中直接编辑';

create table lead_followup (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  lead_id        uuid not null references lead(id) on delete cascade,
  user_id        uuid references app_user(id) on delete set null,
  channel        text not null default 'chat'
                 constraint lead_followup_channel_ck check (channel in ('chat', 'call', 'wecom', 'visit')),
  content        text not null,
  next_action_at timestamptz,
  created_at     timestamptz not null default now()
);
create index lead_followup_lead_idx on lead_followup (lead_id, created_at desc);

-- ---------------------------------------------------------------------------
-- 5. 试听与学员
-- ---------------------------------------------------------------------------
create table trial (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  campus_id     uuid not null references campus(id) on delete restrict,
  lead_id       uuid references lead(id) on delete set null,
  student_name  text not null,
  parent_name   text,
  parent_phone  text,
  course_id     uuid references course(id) on delete set null,
  teacher_id    uuid references app_user(id) on delete set null,
  consultant_id uuid references app_user(id) on delete set null,
  scheduled_at  timestamptz not null,
  duration_min  integer not null default 60,
  status        text not null default 'booked'
                constraint trial_status_ck
                check (status in ('booked', 'attended', 'no_show', 'cancelled', 'converted')),
  result_note   text,
  feedback      jsonb not null default '{}'::jsonb,
  invite_token  text unique,
  invite_sent_at timestamptz,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index trial_org_campus_time_idx on trial (org_id, campus_id, scheduled_at);
create index trial_org_consultant_time_idx on trial (org_id, consultant_id, scheduled_at desc);
create index trial_org_status_time_idx on trial (org_id, status, scheduled_at);
create index trial_lead_idx on trial (lead_id);

comment on table trial is '试听记录。invite_token 用于生成家长邀约落地页 /i/:token';
comment on column trial.status is 'attended 后可按结果转线索/学员；converted 表示已转化';

create table student (
  id               uuid primary key default gen_random_uuid(),
  org_id           uuid not null references org(id) on delete cascade,
  campus_id        uuid not null references campus(id) on delete restrict,
  name             text not null,
  gender           text
                   constraint student_gender_ck check (gender in ('male', 'female', 'unknown')),
  birthday         date,
  parent_name      text,
  parent_phone     text,
  -- 家长端数据作用域（scope=self）依赖此字段
  parent_user_id   uuid references app_user(id) on delete set null,
  lead_id          uuid references lead(id) on delete set null,
  source_trial_id  uuid references trial(id) on delete set null,
  class_group_id   uuid references class_group(id) on delete set null,
  status           text not null default 'active'
                   constraint student_status_ck check (status in ('active', 'paused', 'left')),
  enrolled_at      date,
  balance          numeric(12, 2) not null default 0,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);
create index student_org_campus_status_idx on student (org_id, campus_id, status);
create index student_org_parent_user_idx on student (org_id, parent_user_id);
create index student_class_group_idx on student (class_group_id);
create index student_parent_phone_trgm_idx on student using gin (parent_phone gin_trgm_ops);
create unique index student_org_lead_uq on student (org_id, lead_id) where lead_id is not null;

comment on table student is '正式学员。parent_user_id 让家长只能看到自己孩子';
comment on index student_org_lead_uq is '一条线索最多转成一个学员，防重复转化';

-- 学员点评 / 试听反馈（老师填写，可对家长可见）
create table student_comment (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references org(id) on delete cascade,
  student_id        uuid not null references student(id) on delete cascade,
  trial_id          uuid references trial(id) on delete set null,
  teacher_id        uuid references app_user(id) on delete set null,
  kind              text not null default 'class'
                    constraint student_comment_kind_ck check (kind in ('trial', 'class', 'monthly', 'general')),
  score             integer constraint student_comment_score_ck check (score between 1 and 5),
  content           text not null,
  visible_to_parent boolean not null default true,
  created_at        timestamptz not null default now()
);
create index student_comment_student_idx on student_comment (student_id, created_at desc);
create index student_comment_org_idx on student_comment (org_id, created_at desc);

comment on table student_comment is '老师点评/试听反馈。visible_to_parent 控制家长端可见性';

-- ---------------------------------------------------------------------------
-- 5.1 课时账户与考勤课消
-- ---------------------------------------------------------------------------
create table student_course (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references org(id) on delete cascade,
  student_id        uuid not null references student(id) on delete cascade,
  course_id         uuid not null references course(id) on delete restrict,
  class_group_id    uuid references class_group(id) on delete set null,
  total_lessons     integer not null default 0
                    constraint student_course_total_ck check (total_lessons >= 0),
  used_lessons      integer not null default 0
                    constraint student_course_used_ck check (used_lessons >= 0),
  remaining_lessons integer not null default 0
                    constraint student_course_remain_ck check (remaining_lessons >= 0),
  expires_at        date,
  status            text not null default 'active'
                    constraint student_course_status_ck
                    check (status in ('active', 'exhausted', 'expired', 'refunded')),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index student_course_org_student_idx on student_course (org_id, student_id);
create index student_course_org_course_idx on student_course (org_id, course_id);

comment on table student_course is '学员课时账户。报名购买课时，考勤扣减；余额不足禁止扣课';

create table class_attendance (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references org(id) on delete cascade,
  campus_id         uuid not null references campus(id) on delete restrict,
  class_group_id    uuid not null references class_group(id) on delete cascade,
  class_schedule_id uuid not null references class_schedule(id) on delete cascade,
  student_id        uuid not null references student(id) on delete cascade,
  teacher_id        uuid references app_user(id) on delete set null,
  class_date        date not null,
  status            text not null
                    constraint attendance_status_ck check (status in ('present', 'leave', 'absent')),
  lesson_units      numeric(6, 2) not null default 1
                    constraint attendance_units_ck check (lesson_units > 0),
  note              text,
  created_by        uuid references app_user(id) on delete set null,
  created_at        timestamptz not null default now(),
  constraint attendance_schedule_student_uq unique (class_schedule_id, student_id)
);
create index attendance_org_date_idx on class_attendance (org_id, class_date desc);
create index attendance_student_idx on class_attendance (student_id, class_date desc);
create index attendance_schedule_idx on class_attendance (class_schedule_id);

comment on table class_attendance is '按课次点名：到场/请假/缺席。请假不扣课并生成待补课';

create table lesson_consumption (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references org(id) on delete cascade,
  student_id        uuid not null references student(id) on delete cascade,
  student_course_id uuid references student_course(id) on delete set null,
  attendance_id     uuid references class_attendance(id) on delete set null,
  schedule_id       uuid references class_schedule(id) on delete set null,
  lessons           numeric(6, 2) not null
                    constraint lesson_consumption_units_ck check (lessons <> 0),
  type              text not null default 'normal'
                    constraint lesson_consumption_type_ck
                    check (type in ('normal', 'makeup', 'refund', 'adjust')),
  note              text,
  created_by        uuid references app_user(id) on delete set null,
  created_at        timestamptz not null default now()
);
create index lesson_consumption_org_time_idx on lesson_consumption (org_id, created_at desc);
create index lesson_consumption_student_idx on lesson_consumption (student_id, created_at desc);

comment on table lesson_consumption is '课消流水。每次点名扣课/补课/退课都留一条，便于对账';

create table makeup_lesson (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  student_id     uuid not null references student(id) on delete cascade,
  attendance_id  uuid references class_attendance(id) on delete set null,
  class_group_id uuid references class_group(id) on delete set null,
  schedule_id    uuid references class_schedule(id) on delete set null,
  status         text not null default 'pending'
                 constraint makeup_status_ck check (status in ('pending', 'scheduled', 'done', 'cancelled')),
  scheduled_at   timestamptz,
  note           text,
  created_by     uuid references app_user(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);
create index makeup_lesson_org_status_idx on makeup_lesson (org_id, status, scheduled_at);

comment on table makeup_lesson is '补课安排。学员请假时自动生成 pending，排课后为 scheduled';

-- ---------------------------------------------------------------------------
-- 5.2 合同与预收费合规
-- ---------------------------------------------------------------------------
create table contract_template (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  name       text not null,
  content    text not null,
  version    text not null default 'v1',
  is_active  boolean not null default true,
  created_at timestamptz not null default now(),
  constraint contract_template_org_name_uq unique (org_id, name, version)
);

comment on table contract_template is '机构合同模板，签署合同时引用';

create table student_contract (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  student_id     uuid not null references student(id) on delete cascade,
  template_id    uuid references contract_template(id) on delete set null,
  title          text not null,
  total_amount   numeric(12, 2) not null default 0,
  total_lessons  integer not null default 0
                 constraint student_contract_lessons_ck check (total_lessons >= 0),
  start_date     date not null,
  end_date       date not null,
  status         text not null default 'draft'
                 constraint student_contract_status_ck
                 check (status in ('draft', 'signed', 'expired', 'terminated')),
  signed_at      timestamptz,
  signed_by      text,
  terms          text,
  created_by     uuid references app_user(id) on delete set null,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  constraint student_contract_period_ck check (end_date >= start_date)
);
create index student_contract_org_status_idx on student_contract (org_id, status, end_date);
create index student_contract_student_idx on student_contract (student_id, created_at desc);

comment on table student_contract is '学员合同与签署记录。预收费期限/课时在写入前按机构合规配置校验';

-- ---------------------------------------------------------------------------
-- 5.3 记账式收费与财务
-- ---------------------------------------------------------------------------
create table charge_item (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  name       text not null,
  category   text,
  amount     numeric(12, 2) not null default 0,
  lessons    integer not null default 0,
  status     text not null default 'active'
             constraint charge_item_status_ck check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  constraint charge_item_org_name_uq unique (org_id, name)
);

create table finance_bill (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  student_id   uuid not null references student(id) on delete cascade,
  contract_id  uuid references student_contract(id) on delete set null,
  title        text not null,
  amount_due   numeric(12, 2) not null
               constraint finance_bill_due_ck check (amount_due >= 0),
  amount_paid  numeric(12, 2) not null default 0
               constraint finance_bill_paid_ck check (amount_paid >= 0),
  status       text not null default 'unpaid'
               constraint finance_bill_status_ck
               check (status in ('unpaid', 'partial', 'paid', 'refunded')),
  due_date     date,
  period_start date,
  period_end   date,
  created_by   uuid references app_user(id) on delete set null,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index finance_bill_org_student_idx on finance_bill (org_id, student_id, due_date);
create index finance_bill_org_status_idx on finance_bill (org_id, status, due_date);

comment on table finance_bill is '应收账单。记账式收费，不接在线支付；实收由 payment 流水汇总';

create table payment (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  bill_id     uuid references finance_bill(id) on delete set null,
  direction   text not null default 'receipt'
              constraint payment_direction_ck check (direction in ('receipt', 'refund')),
  amount      numeric(12, 2) not null
              constraint payment_amount_ck check (amount > 0),
  method      text not null default 'other'
              constraint payment_method_ck
              check (method in ('cash', 'wechat', 'alipay', 'bank', 'other')),
  paid_at     timestamptz not null default now(),
  operator_id uuid references app_user(id) on delete set null,
  note        text,
  created_at  timestamptz not null default now()
);
create index payment_org_time_idx on payment (org_id, paid_at desc);
create index payment_org_student_idx on payment (org_id, student_id, paid_at desc);
create index payment_bill_idx on payment (bill_id);

comment on table payment is '收款/退费流水。正负方向由 direction 表示，金额恒为正';

-- ---------------------------------------------------------------------------
-- 6. 任务
-- ---------------------------------------------------------------------------
create table task (
  id                uuid primary key default gen_random_uuid(),
  org_id            uuid not null references org(id) on delete cascade,
  campus_id         uuid references campus(id) on delete set null,
  title             text not null,
  description       text,
  type              text not null default 'other'
                    constraint task_type_ck
                    check (type in ('followup', 'trial_invite', 'report', 'ops', 'other')),
  priority          text not null default 'medium'
                    constraint task_priority_ck check (priority in ('high', 'medium', 'low')),
  status            text not null default 'pending'
                    constraint task_status_ck
                    check (status in ('pending', 'in_progress', 'done', 'cancelled')),
  assignee_user_id  uuid not null references app_user(id) on delete restrict,
  creator_user_id   uuid references app_user(id) on delete set null,
  due_at            timestamptz,
  completed_at      timestamptz,
  result_note       text,
  source_session_id uuid,          -- 外键在 agent_session 建表后补充
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now()
);
create index task_org_assignee_status_idx on task (org_id, assignee_user_id, status, due_at);
create index task_org_creator_idx on task (org_id, creator_user_id, created_at desc);
create index task_source_session_idx on task (source_session_id);

create table task_event (
  id          bigserial primary key,
  org_id      uuid not null references org(id) on delete cascade,
  task_id     uuid not null references task(id) on delete cascade,
  actor_id    uuid references app_user(id) on delete set null,
  event       text not null
              constraint task_event_ck
              check (event in ('created', 'assigned', 'started', 'completed', 'cancelled', 'commented')),
  detail      jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);
create index task_event_task_idx on task_event (task_id, created_at);

-- ---------------------------------------------------------------------------
-- 7. Agent 会话与消息
-- ---------------------------------------------------------------------------
create table agent_session (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  user_id         uuid not null references app_user(id) on delete cascade,
  task_id         uuid references task(id) on delete set null,
  kind            text not null default 'adhoc'
                  constraint agent_session_kind_ck check (kind in ('inbox', 'task', 'adhoc')),
  title           text,
  status          text not null default 'open'
                  constraint agent_session_status_ck check (status in ('open', 'idle', 'archived')),
  -- 会话级草稿：{"draft":{"intent":"trial.create","slots":{...}},"pendingActionId":null}
  context         jsonb not null default '{}'::jsonb,
  last_message_at timestamptz not null default now(),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);
create index agent_session_user_idx on agent_session (org_id, user_id, last_message_at desc);
create index agent_session_task_idx on agent_session (task_id);
create unique index agent_session_inbox_uq on agent_session (user_id)
  where kind = 'inbox' and status <> 'archived';

comment on table agent_session is '任务会话。kind=inbox 为每人唯一的"今日待办"会话；kind=task 与任务一一对应';

alter table task
  add constraint task_source_session_fk
  foreign key (source_session_id) references agent_session(id) on delete set null;

create table agent_message (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  session_id    uuid not null references agent_session(id) on delete cascade,
  role          text not null
                constraint agent_message_role_ck check (role in ('user', 'assistant', 'tool', 'system')),
  content       text not null default '',
  cards         jsonb not null default '[]'::jsonb,
  tool_calls    jsonb not null default '[]'::jsonb,
  tokens_in     integer,
  tokens_out    integer,
  latency_ms    integer,
  client_msg_id text,
  created_at    timestamptz not null default now()
);
create index agent_message_session_idx on agent_message (session_id, created_at);
create unique index agent_message_client_uq on agent_message (session_id, client_msg_id)
  where client_msg_id is not null;

comment on index agent_message_client_uq is '同一会话内 clientMsgId 唯一，保证消息重发不重复落库';

create table agent_pending_action (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  session_id      uuid not null references agent_session(id) on delete cascade,
  user_id         uuid not null references app_user(id) on delete cascade,
  tool_name       text not null,
  args            jsonb not null,
  summary         text not null,
  risk_level      text not null default 'high'
                  constraint pending_risk_ck check (risk_level in ('medium', 'high')),
  status          text not null default 'pending'
                  constraint pending_status_ck
                  check (status in ('pending', 'confirmed', 'cancelled', 'expired', 'failed')),
  idempotency_key text not null unique,
  expires_at      timestamptz not null,
  resolved_at     timestamptz,
  result          jsonb,
  created_at      timestamptz not null default now()
);
create index pending_session_idx on agent_pending_action (session_id, status);
create index pending_expire_idx on agent_pending_action (expires_at) where status = 'pending';

comment on table agent_pending_action is '高风险写操作的两阶段确认单。confirm 时按幂等键只执行一次';

create table agent_tool_call (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  session_id      uuid references agent_session(id) on delete set null,
  message_id      uuid references agent_message(id) on delete set null,
  user_id         uuid references app_user(id) on delete set null,
  tool_name       text not null,
  args            jsonb not null default '{}'::jsonb,
  status          text not null
                  constraint tool_call_status_ck check (status in ('ok', 'denied', 'error')),
  error_code      text,
  result_summary  jsonb not null default '{}'::jsonb,
  latency_ms      integer,
  idempotency_key text,
  created_at      timestamptz not null default now()
);
create index tool_call_org_time_idx on agent_tool_call (org_id, created_at desc);
create index tool_call_session_idx on agent_tool_call (session_id, created_at);
create unique index tool_call_idem_uq on agent_tool_call (idempotency_key)
  where idempotency_key is not null;

-- ---------------------------------------------------------------------------
-- 8. 审计日志（append-only）
-- ---------------------------------------------------------------------------
create table audit_log (
  id            bigserial primary key,
  org_id        uuid not null references org(id) on delete cascade,
  actor_user_id uuid references app_user(id) on delete set null,
  actor_role    text,
  session_id    uuid,
  request_id    text,
  action        text not null,           -- 例：lead.search / report.business_summary
  resource_type text not null,           -- lead / trial / student / task / report / permission
  resource_id   text,
  decision      text not null
                constraint audit_decision_ck check (decision in ('allow', 'deny')),
  reason        text,
  before        jsonb,
  after         jsonb,
  ip            inet,
  user_agent    text,
  created_at    timestamptz not null default now()
);
create index audit_org_time_idx on audit_log (org_id, created_at desc);
create index audit_actor_time_idx on audit_log (actor_user_id, created_at desc);
create index audit_resource_idx on audit_log (resource_type, resource_id);
create index audit_deny_idx on audit_log (org_id, created_at desc) where decision = 'deny';

comment on table audit_log is '审计日志：所有工具调用（含读）与越权拒绝。禁止 UPDATE/DELETE';

create or replace function forbid_mutation() returns trigger
language plpgsql as $$
begin
  raise exception 'audit_log is append-only: % is not allowed', tg_op;
end;
$$;

create trigger audit_log_no_update
  before update or delete on audit_log
  for each row execute function forbid_mutation();

-- ---------------------------------------------------------------------------
-- 9. 通知与报表快照
-- ---------------------------------------------------------------------------
create table notification (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  user_id      uuid not null references app_user(id) on delete cascade,
  kind         text not null
               constraint notification_kind_ck
               check (kind in ('digest', 'task_assigned', 'trial_reminder', 'contract_expiry', 'finance_reminder', 'homework', 'assessment', 'message', 'arrival', 'growth', 'system')),
  title        text not null,
  body         text not null default '',
  payload      jsonb not null default '{}'::jsonb,
  channel      text not null default 'in_app'
               constraint notification_channel_ck check (channel in ('in_app', 'wecom', 'miniprogram', 'webhook')),
  status       text not null default 'pending'
               constraint notification_status_ck check (status in ('pending', 'sent', 'failed', 'read')),
  dedupe_key   text not null,
  scheduled_at timestamptz not null default now(),
  sent_at      timestamptz,
  read_at      timestamptz,
  created_at   timestamptz not null default now(),
  constraint notification_dedupe_uq unique (user_id, dedupe_key)
);
create index notification_user_status_idx on notification (user_id, status, scheduled_at);

comment on column notification.dedupe_key is '幂等键，例：digest:2026-12-14 / task:<taskId>:assigned';

create table report_snapshot (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  campus_id    uuid references campus(id) on delete set null,
  period_type  text not null
               constraint report_period_ck check (period_type in ('day', 'week', 'month', 'custom')),
  period_start date not null,
  period_end   date not null,
  metrics      jsonb not null,
  generated_by uuid references app_user(id) on delete set null,
  session_id   uuid references agent_session(id) on delete set null,
  created_at   timestamptz not null default now(),
  constraint report_period_order_ck check (period_end >= period_start)
);
create index report_org_period_idx on report_snapshot (org_id, period_start desc);

comment on table report_snapshot is '报表快照，便于复盘"当时给领导看的是什么数"';

-- ---------------------------------------------------------------------------
-- 10. updated_at 触发器
-- ---------------------------------------------------------------------------
create or replace function set_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger org_updated_at before update on org
  for each row execute function set_updated_at();
create trigger app_user_updated_at before update on app_user
  for each row execute function set_updated_at();
create trigger lead_updated_at before update on lead
  for each row execute function set_updated_at();
create trigger lead_profile_updated_at before update on lead_profile
  for each row execute function set_updated_at();
create trigger trial_updated_at before update on trial
  for each row execute function set_updated_at();
create trigger student_updated_at before update on student
  for each row execute function set_updated_at();
create trigger task_updated_at before update on task
  for each row execute function set_updated_at();
create trigger agent_session_updated_at before update on agent_session
  for each row execute function set_updated_at();
create trigger class_schedule_updated_at before update on class_schedule
  for each row execute function set_updated_at();
create trigger student_course_updated_at before update on student_course
  for each row execute function set_updated_at();
create trigger makeup_lesson_updated_at before update on makeup_lesson
  for each row execute function set_updated_at();
create trigger student_contract_updated_at before update on student_contract
  for each row execute function set_updated_at();
create trigger finance_bill_updated_at before update on finance_bill
  for each row execute function set_updated_at();

-- ===========================================================================
-- 9. 第二批扩展：增长 / 教学教务 / 财务订单 / 多校区 / 开放平台
-- ===========================================================================

-- ---------------------------- 9.1 招生活动与增长 ---------------------------
create table campaign (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  campus_id      uuid references campus(id) on delete set null,
  name           text not null,
  slug           text not null,
  template_key   text not null default 'trial_class'
                 constraint campaign_template_ck
                 check (template_key in ('trial_class', 'group_buy', 'limited_discount', 'referral')),
  campaign_type  text not null default 'template'
                 constraint campaign_type_ck check (campaign_type in ('template', 'group_buy', 'limited')),
  course_id      uuid references course(id) on delete set null,
  price          numeric(12, 2) not null default 0,
  original_price numeric(12, 2),
  quota          integer not null default 30,
  joined         integer not null default 0,
  starts_at      date,
  ends_at        date,
  status         text not null default 'active'
                 constraint campaign_status_ck check (status in ('active', 'ended', 'draft')),
  settings       jsonb not null default '{}'::jsonb,
  created_by     uuid references app_user(id) on delete set null,
  created_at     timestamptz not null default now(),
  constraint campaign_org_slug_uq unique (org_id, slug)
);
create index campaign_org_status_idx on campaign (org_id, status, starts_at);

comment on table campaign is '招生活动：落地页、报名二维码、拼团/限时活动共用';

alter table lead add column if not exists campaign_id uuid references campaign(id) on delete set null;
alter table lead add column if not exists channel text not null default 'other';
alter table lead add column if not exists referral_code text;
alter table lead add column if not exists external_id text;
alter table lead add column if not exists merged_into uuid references lead(id) on delete set null;
alter table lead add column if not exists call_count integer not null default 0;
alter table lead add column if not exists last_follow_at timestamptz;

create unique index if not exists lead_org_external_uq
  on lead (org_id, external_id) where external_id is not null;
create index if not exists lead_org_channel_idx on lead (org_id, channel, created_at desc);

create table referral (
  id                   uuid primary key default gen_random_uuid(),
  org_id               uuid not null references org(id) on delete cascade,
  referrer_student_id  uuid not null references student(id) on delete cascade,
  code                 text not null,
  invitee_lead_id      uuid references lead(id) on delete set null,
  invitee_student_id   uuid references student(id) on delete set null,
  status               text not null default 'invited'
                       constraint referral_status_ck check (status in ('invited', 'registered', 'enrolled')),
  reward_amount        numeric(12, 2) not null default 0,
  reward_status        text not null default 'pending'
                       constraint referral_reward_ck check (reward_status in ('pending', 'settled', 'none')),
  created_at           timestamptz not null default now(),
  constraint referral_org_code_uq unique (org_id, code)
);
create index referral_referrer_idx on referral (org_id, referrer_student_id, created_at desc);

create table call_log (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  lead_id      uuid references lead(id) on delete set null,
  student_id   uuid references student(id) on delete set null,
  user_id      uuid references app_user(id) on delete set null,
  phone        text,
  direction    text not null default 'outbound'
               constraint call_direction_ck check (direction in ('outbound', 'inbound')),
  duration_sec integer not null default 0,
  result       text,
  note         text,
  created_at   timestamptz not null default now()
);
create index call_log_org_time_idx on call_log (org_id, created_at desc);

-- ---------------------------- 9.2 学员状态 / 转班 / 标签 -------------------
create table student_status_log (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  from_status text,
  to_status   text not null,
  reason      text,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index student_status_log_student_idx on student_status_log (student_id, created_at desc);

create table student_tag (
  org_id     uuid not null references org(id) on delete cascade,
  student_id uuid not null references student(id) on delete cascade,
  tag        text not null,
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (student_id, tag)
);
create index student_tag_org_idx on student_tag (org_id, tag);

create table transfer_record (
  id                  uuid primary key default gen_random_uuid(),
  org_id              uuid not null references org(id) on delete cascade,
  student_id          uuid not null references student(id) on delete cascade,
  from_class_group_id uuid references class_group(id) on delete set null,
  to_class_group_id   uuid references class_group(id) on delete set null,
  price_diff          numeric(12, 2) not null default 0,
  bill_id             uuid references finance_bill(id) on delete set null,
  status              text not null default 'done'
                      constraint transfer_status_ck check (status in ('pending', 'done', 'cancelled')),
  created_by          uuid references app_user(id) on delete set null,
  created_at          timestamptz not null default now()
);
create index transfer_record_student_idx on transfer_record (org_id, student_id, created_at desc);

-- ---------------------------- 9.3 排课变更 / 自助签到 ----------------------
create table schedule_change (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  schedule_id   uuid not null references class_schedule(id) on delete cascade,
  change_type   text not null
                constraint schedule_change_type_ck check (change_type in ('reschedule', 'cancel', 'restore')),
  from_start_at timestamptz,
  to_start_at   timestamptz,
  reason        text,
  created_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index schedule_change_schedule_idx on schedule_change (schedule_id, created_at desc);

create table arrival_event (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  schedule_id uuid references class_schedule(id) on delete set null,
  event       text not null
              constraint arrival_event_ck check (event in ('arrive', 'leave')),
  source      text not null default 'self'
              constraint arrival_source_ck check (source in ('self', 'qr', 'face')),
  occurred_at timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create index arrival_event_org_time_idx on arrival_event (org_id, occurred_at desc);
create index arrival_event_student_idx on arrival_event (student_id, occurred_at desc);

-- ---------------------------- 9.4 教学教务 ---------------------------------
create table lesson_plan (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  course_id  uuid references course(id) on delete set null,
  title      text not null,
  content    text not null,
  tags       text[] not null default '{}',
  created_by uuid references app_user(id) on delete set null,
  created_at timestamptz not null default now()
);
create index lesson_plan_org_course_idx on lesson_plan (org_id, course_id, created_at desc);

create table homework (
  id             uuid primary key default gen_random_uuid(),
  org_id         uuid not null references org(id) on delete cascade,
  campus_id      uuid references campus(id) on delete set null,
  class_group_id uuid references class_group(id) on delete set null,
  course_id      uuid references course(id) on delete set null,
  schedule_id    uuid references class_schedule(id) on delete set null,
  title          text not null,
  content        text not null,
  due_at         timestamptz,
  status         text not null default 'open'
                 constraint homework_status_ck check (status in ('open', 'closed')),
  created_by     uuid references app_user(id) on delete set null,
  created_at     timestamptz not null default now()
);
create index homework_org_class_idx on homework (org_id, class_group_id, created_at desc);

create table homework_submission (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  homework_id  uuid not null references homework(id) on delete cascade,
  student_id   uuid not null references student(id) on delete cascade,
  content      text not null,
  status       text not null default 'submitted'
               constraint homework_submission_status_ck check (status in ('submitted', 'graded')),
  score        integer,
  feedback     text,
  submitted_at timestamptz not null default now(),
  graded_at    timestamptz,
  graded_by    uuid references app_user(id) on delete set null,
  constraint homework_submission_uq unique (homework_id, student_id)
);
create index homework_submission_org_idx on homework_submission (org_id, student_id, submitted_at desc);

create table assessment (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  course_id   uuid references course(id) on delete set null,
  title       text not null,
  score       numeric(6, 2) not null default 0,
  full_score  numeric(6, 2) not null default 100,
  weak_points text,
  report      text,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index assessment_student_idx on assessment (org_id, student_id, created_at desc);

create table question (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  course_id       uuid references course(id) on delete set null,
  knowledge_point text not null,
  qtype           text not null default 'choice'
                  constraint question_type_ck check (qtype in ('choice', 'fill', 'solve')),
  content         text not null,
  answer          text,
  difficulty      integer not null default 2
                  constraint question_difficulty_ck check (difficulty between 1 and 5),
  created_by      uuid references app_user(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index question_org_point_idx on question (org_id, knowledge_point);

create table payroll_period (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  month      text not null,
  teacher_id uuid not null references app_user(id) on delete cascade,
  lessons    numeric(8, 2) not null default 0,
  amount     numeric(12, 2) not null default 0,
  status     text not null default 'draft'
             constraint payroll_status_ck check (status in ('draft', 'confirmed')),
  created_at timestamptz not null default now(),
  constraint payroll_org_month_teacher_uq unique (org_id, month, teacher_id)
);

-- ---------------------------- 9.5 收费方案 / 订单 / 退费 -------------------
create table charge_plan (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  course_id  uuid references course(id) on delete set null,
  name       text not null,
  mode       text not null default 'lesson_package'
             constraint charge_plan_mode_ck check (mode in ('lesson_package', 'period', 'both')),
  price      numeric(12, 2) not null default 0,
  lessons    integer not null default 0,
  months     integer not null default 0,
  status     text not null default 'active'
             constraint charge_plan_status_ck check (status in ('active', 'archived')),
  created_at timestamptz not null default now(),
  constraint charge_plan_org_name_uq unique (org_id, course_id, name)
);

create table enrollment_order (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  student_id      uuid not null references student(id) on delete cascade,
  course_id       uuid references course(id) on delete set null,
  plan_id         uuid references charge_plan(id) on delete set null,
  title           text not null,
  amount          numeric(12, 2) not null default 0,
  discount_amount numeric(12, 2) not null default 0,
  final_amount    numeric(12, 2) not null default 0,
  paid_amount     numeric(12, 2) not null default 0,
  status          text not null default 'pending'
                  constraint enrollment_order_status_ck check (status in ('pending', 'partial', 'paid', 'cancelled')),
  discount_label  text,
  bill_id         uuid references finance_bill(id) on delete set null,
  created_by      uuid references app_user(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index enrollment_order_org_student_idx on enrollment_order (org_id, student_id, created_at desc);

create table refund_request (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  student_id   uuid not null references student(id) on delete cascade,
  bill_id      uuid references finance_bill(id) on delete set null,
  order_id     uuid references enrollment_order(id) on delete set null,
  amount       numeric(12, 2) not null
               constraint refund_request_amount_ck check (amount > 0),
  reason       text,
  status       text not null default 'pending'
               constraint refund_request_status_ck check (status in ('pending', 'approved', 'rejected', 'refunded')),
  requested_by uuid references app_user(id) on delete set null,
  approved_by  uuid references app_user(id) on delete set null,
  decided_at   timestamptz,
  created_at   timestamptz not null default now()
);
create index refund_request_org_status_idx on refund_request (org_id, status, created_at desc);

create table receipt (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  payment_id uuid references payment(id) on delete set null,
  student_id uuid not null references student(id) on delete cascade,
  no         text not null,
  rtype      text not null default 'receipt'
             constraint receipt_type_ck check (rtype in ('receipt', 'invoice')),
  amount     numeric(12, 2) not null default 0,
  status     text not null default 'issued'
             constraint receipt_status_ck check (status in ('requested', 'issued', 'void')),
  created_at timestamptz not null default now(),
  constraint receipt_org_no_uq unique (org_id, no)
);

create table approval_request (
  id                 uuid primary key default gen_random_uuid(),
  org_id             uuid not null references org(id) on delete cascade,
  campus_id          uuid references campus(id) on delete set null,
  rtype              text not null
                     constraint approval_type_ck check (rtype in ('refund', 'discount', 'transfer')),
  payload            jsonb not null default '{}'::jsonb,
  status             text not null default 'pending_campus'
                     constraint approval_status_ck check (status in ('pending_campus', 'pending_group', 'approved', 'rejected')),
  requested_by       uuid references app_user(id) on delete set null,
  campus_approved_by uuid references app_user(id) on delete set null,
  group_approved_by  uuid references app_user(id) on delete set null,
  created_at         timestamptz not null default now()
);
create index approval_request_org_status_idx on approval_request (org_id, status, created_at desc);

-- ---------------------------- 9.6 家校互动 ---------------------------------
create table parent_message (
  id            uuid primary key default gen_random_uuid(),
  org_id        uuid not null references org(id) on delete cascade,
  student_id    uuid not null references student(id) on delete cascade,
  parent_user_id uuid references app_user(id) on delete set null,
  direction     text not null default 'inbound'
                constraint parent_message_direction_ck check (direction in ('inbound', 'outbound')),
  content       text not null,
  status        text not null default 'open'
                constraint parent_message_status_ck check (status in ('open', 'replied', 'closed')),
  replied_by    uuid references app_user(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index parent_message_org_status_idx on parent_message (org_id, status, created_at desc);

create table leave_request (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  student_id  uuid not null references student(id) on delete cascade,
  schedule_id uuid references class_schedule(id) on delete set null,
  reason      text,
  status      text not null default 'pending'
              constraint leave_request_status_ck check (status in ('pending', 'approved', 'rejected')),
  decided_by  uuid references app_user(id) on delete set null,
  decided_at  timestamptz,
  created_at  timestamptz not null default now()
);
create index leave_request_org_status_idx on leave_request (org_id, status, created_at desc);

-- ---------------------------- 9.7 开放平台 / 集成 --------------------------
create table api_key (
  id           uuid primary key default gen_random_uuid(),
  org_id       uuid not null references org(id) on delete cascade,
  name         text not null,
  key_prefix   text not null,
  key_hash     text not null,
  scopes       text[] not null default '{}',
  rate_limit   integer not null default 600,
  status       text not null default 'active'
               constraint api_key_status_ck check (status in ('active', 'disabled')),
  last_used_at timestamptz,
  created_by   uuid references app_user(id) on delete set null,
  created_at   timestamptz not null default now()
);
create unique index api_key_hash_uq on api_key (key_hash);
create index api_key_org_idx on api_key (org_id, status);

create table webhook_subscription (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  url        text not null,
  events     text[] not null default '{}',
  secret     text,
  status     text not null default 'active'
             constraint webhook_subscription_status_ck check (status in ('active', 'disabled')),
  created_at timestamptz not null default now()
);
create index webhook_subscription_org_idx on webhook_subscription (org_id, status);

create table webhook_delivery (
  id              uuid primary key default gen_random_uuid(),
  org_id          uuid not null references org(id) on delete cascade,
  subscription_id uuid not null references webhook_subscription(id) on delete cascade,
  event           text not null,
  payload         jsonb not null default '{}'::jsonb,
  status          text not null default 'pending'
                  constraint webhook_delivery_status_ck check (status in ('pending', 'success', 'failed')),
  attempts        integer not null default 0,
  next_retry_at   timestamptz,
  last_error      text,
  created_at      timestamptz not null default now()
);
create index webhook_delivery_sub_idx on webhook_delivery (subscription_id, created_at desc);

create table integration_config (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  provider   text not null,
  config     jsonb not null default '{}'::jsonb,
  status     text not null default 'disabled'
             constraint integration_status_ck check (status in ('enabled', 'disabled')),
  updated_at timestamptz not null default now(),
  constraint integration_org_provider_uq unique (org_id, provider)
);

create table wecom_config (
  org_id     uuid primary key references org(id) on delete cascade,
  corp_id    text,
  agent_id   text,
  secret     text,
  status     text not null default 'disabled'
             constraint wecom_status_ck check (status in ('enabled', 'disabled')),
  updated_at timestamptz not null default now()
);

create table wechat_notify_log (
  id         uuid primary key default gen_random_uuid(),
  org_id     uuid not null references org(id) on delete cascade,
  user_id    uuid references app_user(id) on delete set null,
  template   text not null,
  payload    jsonb not null default '{}'::jsonb,
  status     text not null default 'queued'
             constraint wechat_notify_status_ck check (status in ('queued', 'sent', 'failed', 'simulated')),
  created_at timestamptz not null default now()
);

create table ops_change_log (
  id          uuid primary key default gen_random_uuid(),
  org_id      uuid not null references org(id) on delete cascade,
  entity_type text not null,
  entity_id   uuid not null,
  action      text not null,
  before      jsonb,
  after       jsonb,
  undone      boolean not null default false,
  created_by  uuid references app_user(id) on delete set null,
  created_at  timestamptz not null default now()
);
create index ops_change_log_org_idx on ops_change_log (org_id, created_at desc);

-- ---------------------------- 9.8 集团定价 / Webhook 回执 ------------------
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

insert into schema_migration (version) values ('0001_init') on conflict do nothing;
insert into schema_migration (version) values ('0003_attendance_finance_contract') on conflict do nothing;
insert into schema_migration (version) values ('0004_growth_academic_platform') on conflict do nothing;

commit;
