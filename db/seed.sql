-- ============================================================================
-- 演示种子数据（固定 UUID，可重复执行）
-- 文件：02-seed.sql
-- 用法：psql -d vertical_agent -v ON_ERROR_STOP=1 -f db/seed.sql
-- 说明：
--   1) 固定 UUID 便于演示脚本与截图复现；
--   2) 所有 insert 均 on conflict do nothing，可反复执行；
--   3) 日期基于 current_date 生成，任何时间运行都有"今天/明天/逾期"数据。
-- ============================================================================

begin;

-- ---------------------------- 机构 / 校区 ----------------------------------
insert into org (id, code, name, settings) values
  ('00000000-0000-0000-0000-000000000001', 'demo-edu', '启明教育（演示机构）',
   '{"digestTime":"08:00","aiReception":true,"address":"郑州市金水区文化路 88 号","compliance":{"maxPrepayMonths":3,"maxPrepayLessons":60,"remindDaysBefore":30},"llm":{"provider":"rule","baseUrl":"https://api.openai.com/v1","model":"gpt-4o-mini","temperature":0.2,"maxTokens":800,"persona":"你是启明教育的招生与教学业务助理，语气专业、简洁、务实。","scripts":"成交话术：先确认孩子年级与薄弱点，再给出试听安排与到访提醒。"},"webhook":{"enabled":false,"url":""}}'::jsonb)
on conflict (id) do nothing;

insert into campus (id, org_id, name, address) values
  ('00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000001', '金水校区', '金水区文化路 88 号'),
  ('00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000001', '郑东校区', '郑东新区商务外环 12 号')
on conflict (id) do nothing;

-- ---------------------------- 用户 ----------------------------------------
insert into app_user (id, org_id, name, phone, status, wecom_userid, password_hash) values
  ('00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000001', '平台管理员', '13800000001', 'active', 'demo_admin', 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb'),
  ('00000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000001', '王校长',     '13800000002', 'active', 'demo_principal', 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb'),
  ('00000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000001', '张三',       '13800000003', 'active', 'demo_zhangsan', 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb'),
  ('00000000-0000-0000-0000-000000000204', '00000000-0000-0000-0000-000000000001', '李四',       '13800000004', 'active', 'demo_lisi', 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb'),
  ('00000000-0000-0000-0000-000000000205', '00000000-0000-0000-0000-000000000001', '陈老师',     '13800000005', 'active', 'demo_chen', 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb'),
  ('00000000-0000-0000-0000-000000000206', '00000000-0000-0000-0000-000000000001', '王女士',     '13800138000', 'active', null, 'scrypt$demo-seed-salt-01$659f38e4f4632a80f899588cb6c1e44814b5118b8f3136ccf3478d765ab3f54bc23efc54d3e9e0a808f6eba1f912655cc289937841e5baebb161217709625adb')
on conflict (id) do nothing;

-- ---------------------------- 角色 ----------------------------------------
insert into app_role (id, code, name, description) values
  ('00000000-0000-0000-0000-000000000301', 'admin',      '机构管理员', '全机构数据，管理配置与审计'),
  ('00000000-0000-0000-0000-000000000302', 'principal',  '校长',       '所辖校区经营数据与任务分派'),
  ('00000000-0000-0000-0000-000000000303', 'consultant', '招生顾问',   '本人负责的线索、试听、学员'),
  ('00000000-0000-0000-0000-000000000304', 'teacher',    '老师',       '本人任教班级的学员与试听'),
  ('00000000-0000-0000-0000-000000000305', 'parent',     '家长',       '本人子女的学员与试听信息')
on conflict (id) do nothing;

-- ---------------------------- 权限点 --------------------------------------
insert into permission (id, code, resource, action, description) values
  ('00000000-0000-0000-0000-000000000401', 'lead:read',    'lead',    'read',   '查询线索与画像'),
  ('00000000-0000-0000-0000-000000000402', 'lead:create',  'lead',    'create', '新增线索'),
  ('00000000-0000-0000-0000-000000000403', 'lead:update',  'lead',    'update', '更新线索状态/跟进'),
  ('00000000-0000-0000-0000-000000000404', 'lead:assign',  'lead',    'assign', '转移线索归属'),
  ('00000000-0000-0000-0000-000000000405', 'trial:read',   'trial',   'read',   '查询试听'),
  ('00000000-0000-0000-0000-000000000406', 'trial:create', 'trial',   'create', '登记试听'),
  ('00000000-0000-0000-0000-000000000407', 'trial:update', 'trial',   'update', '回填试听结果/生成邀约'),
  ('00000000-0000-0000-0000-000000000408', 'student:read', 'student', 'read',   '查询学员'),
  ('00000000-0000-0000-0000-000000000409', 'student:create','student','create','线索转学员'),
  ('00000000-0000-0000-0000-000000000410', 'student:update','student','update','更新学员信息'),
  ('00000000-0000-0000-0000-000000000411', 'report:read',  'report',  'read',   '查看经营报表'),
  ('00000000-0000-0000-0000-000000000412', 'task:read',    'task',    'read',   '查看任务'),
  ('00000000-0000-0000-0000-000000000413', 'task:create',  'task',    'create', '创建任务'),
  ('00000000-0000-0000-0000-000000000414', 'task:assign',  'task',    'assign', '分派任务给他人'),
  ('00000000-0000-0000-0000-000000000415', 'task:update',  'task',    'update', '更新自己任务状态'),
  ('00000000-0000-0000-0000-000000000416', 'member:read',  'member',  'read',   '查询机构成员'),
  ('00000000-0000-0000-0000-000000000417', 'audit:read',   'audit',   'read',   '查看审计日志'),
  ('00000000-0000-0000-0000-000000000418', 'lead:claim',   'lead',    'claim',  '认领公海线索'),
  ('00000000-0000-0000-0000-000000000419', 'course:read',  'course',  'read',   '查看课程'),
  ('00000000-0000-0000-0000-000000000420', 'course:create','course',  'create', '新建课程'),
  ('00000000-0000-0000-0000-000000000421', 'schedule:read','schedule','read',   '查看排课'),
  ('00000000-0000-0000-0000-000000000422', 'schedule:create','schedule','create','新增排课'),
  ('00000000-0000-0000-0000-000000000423', 'comment:read', 'comment', 'read',   '查看学员点评'),
  ('00000000-0000-0000-0000-000000000424', 'comment:create','comment','create', '填写学员点评'),
  ('00000000-0000-0000-0000-000000000425', 'org:manage',   'org',     'manage', '机构配置与成员管理'),
  ('00000000-0000-0000-0000-000000000426', 'attendance:read',  'attendance', 'read',   '查看考勤记录'),
  ('00000000-0000-0000-0000-000000000427', 'attendance:create','attendance', 'create', '点名与考勤登记'),
  ('00000000-0000-0000-0000-000000000428', 'lesson:read',      'lesson',     'read',   '查看课时与课消'),
  ('00000000-0000-0000-0000-000000000429', 'makeup:read',      'makeup',     'read',   '查看补课安排'),
  ('00000000-0000-0000-0000-000000000430', 'makeup:create',    'makeup',     'create', '安排补课'),
  ('00000000-0000-0000-0000-000000000431', 'finance:read',     'finance',    'read',   '查看账单与收款'),
  ('00000000-0000-0000-0000-000000000432', 'finance:create',   'finance',    'create', '登记收款与退费'),
  ('00000000-0000-0000-0000-000000000433', 'contract:read',    'contract',   'read',   '查看合同'),
  ('00000000-0000-0000-0000-000000000434', 'contract:create',  'contract',   'create', '签署与创建合同')
on conflict (id) do nothing;
-- 兼容重复执行：权限码已存在但 ID 不同时补充缺失项
insert into permission (code, resource, action, description) values
  ('lead:claim', 'lead', 'claim', '认领公海线索'),
  ('course:read', 'course', 'read', '查看课程'),
  ('course:create', 'course', 'create', '新建课程'),
  ('schedule:read', 'schedule', 'read', '查看排课'),
  ('schedule:create', 'schedule', 'create', '新增排课'),
  ('comment:read', 'comment', 'read', '查看学员点评'),
  ('comment:create', 'comment', 'create', '填写学员点评'),
  ('org:manage', 'org', 'manage', '机构配置与成员管理'),
  ('attendance:read', 'attendance', 'read', '查看考勤记录'),
  ('attendance:create', 'attendance', 'create', '点名与考勤登记'),
  ('lesson:read', 'lesson', 'read', '查看课时与课消'),
  ('makeup:read', 'makeup', 'read', '查看补课安排'),
  ('makeup:create', 'makeup', 'create', '安排补课'),
  ('finance:read', 'finance', 'read', '查看账单与收款'),
  ('finance:create', 'finance', 'create', '登记收款与退费'),
  ('contract:read', 'contract', 'read', '查看合同'),
  ('contract:create', 'contract', 'create', '签署与创建合同')
on conflict (code) do nothing;

-- 管理员：全部权限
insert into role_permission (role_id, permission_id)
select r.id, p.id from app_role r cross join permission p
where r.code = 'admin'
on conflict do nothing;

-- 校长：除配置外全部（含审计）
insert into role_permission (role_id, permission_id)
select r.id, p.id from app_role r join permission p on p.code = any (array[
  'lead:read','lead:create','lead:update','lead:assign','lead:claim',
  'trial:read','trial:create','trial:update',
  'student:read','student:create','student:update',
  'report:read','task:read','task:create','task:assign','task:update',
  'member:read','audit:read',
  'course:read','course:create','schedule:read','schedule:create',
  'comment:read','comment:create',
  'attendance:read','attendance:create','lesson:read','makeup:read','makeup:create',
  'finance:read','finance:create','contract:read','contract:create'])
where r.code = 'principal'
on conflict do nothing;

-- 顾问：线索/试听/学员只读 + 本人线索转学员 + 本人任务
insert into role_permission (role_id, permission_id)
select r.id, p.id from app_role r join permission p on p.code = any (array[
  'lead:read','lead:create','lead:update','lead:claim',
  'trial:read','trial:create','trial:update',
  'student:read','student:create',
  'task:read','task:update',
  'member:read','course:read','schedule:read','comment:read',
  'attendance:read','lesson:read','makeup:read','finance:read','contract:read'])
where r.code = 'consultant'
on conflict do nothing;

-- 老师：本人班级学员 + 试听 + 排课 + 点评 + 任务
insert into role_permission (role_id, permission_id)
select r.id, p.id from app_role r join permission p on p.code = any (array[
  'student:read','trial:read','task:read','task:update',
  'course:read','schedule:read','comment:read','comment:create',
  'attendance:read','attendance:create','lesson:read','makeup:read','makeup:create'])
where r.code = 'teacher'
on conflict do nothing;

-- 家长：只能看自己孩子
insert into role_permission (role_id, permission_id)
select r.id, p.id from app_role r join permission p on p.code = any (array[
  'student:read','trial:read','comment:read',
  'attendance:read','lesson:read','makeup:read','finance:read','contract:read'])
where r.code = 'parent'
on conflict do nothing;

-- ---------------------------- 用户角色与作用域 ------------------------------
insert into user_role (id, org_id, user_id, role_id, scope, campus_ids) values
  ('00000000-0000-0000-0000-000000000501', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000201', '00000000-0000-0000-0000-000000000301', 'org', '{}'),
  ('00000000-0000-0000-0000-000000000502', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000202', '00000000-0000-0000-0000-000000000302', 'campus',
   array['00000000-0000-0000-0000-000000000101']::uuid[]),
  ('00000000-0000-0000-0000-000000000503', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000303', 'own', '{}'),
  ('00000000-0000-0000-0000-000000000504', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000204', '00000000-0000-0000-0000-000000000303', 'own', '{}'),
  ('00000000-0000-0000-0000-000000000505', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000205', '00000000-0000-0000-0000-000000000304', 'class', '{}'),
  ('00000000-0000-0000-0000-000000000506', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000206', '00000000-0000-0000-0000-000000000305', 'self', '{}')
on conflict (id) do nothing;

-- ---------------------------- 课程 / 班级 ----------------------------------
insert into course (id, org_id, name, category, price, duration_min) values
  ('00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000001', '趣味数学', '学科', 4800.00, 60),
  ('00000000-0000-0000-0000-000000000602', '00000000-0000-0000-0000-000000000001', '少儿编程', '素质', 6800.00, 90),
  ('00000000-0000-0000-0000-000000000603', '00000000-0000-0000-0000-000000000001', '英语口语', '学科', 5200.00, 60)
on conflict (id) do nothing;

insert into class_group (id, org_id, campus_id, course_id, name, teacher_id, capacity, enrolled_count) values
  ('00000000-0000-0000-0000-000000000701', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000601', '趣味数学 A 班',
   '00000000-0000-0000-0000-000000000205', 12, 2),
  ('00000000-0000-0000-0000-000000000702', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000602', '少儿编程 入门班',
   '00000000-0000-0000-0000-000000000205', 10, 0)
on conflict (id) do nothing;

-- 排课：今天 / 明天各一节，供老师课表与排课视图演示
insert into class_schedule (id, org_id, campus_id, class_group_id, course_id, teacher_id,
                            start_at, end_at, room, status, note, created_by) values
  ('00000000-0000-0000-0000-000000001301', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000205',
   (current_date + time '15:00'), (current_date + time '16:00'), '金水 A101', 'scheduled',
   '本周第三次课，讲应用题', '00000000-0000-0000-0000-000000000202'),
  ('00000000-0000-0000-0000-000000001302', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000702',
   '00000000-0000-0000-0000-000000000602', '00000000-0000-0000-0000-000000000205',
   ((current_date + 1) + time '10:00'), ((current_date + 1) + time '11:30'), '金水 B203', 'scheduled',
   '编程入门第一课', '00000000-0000-0000-0000-000000000202')
on conflict (id) do nothing;
insert into lead (id, org_id, campus_id, student_name, parent_name, parent_phone, grade, child_age,
                  source, status, intention_level, score, owner_user_id, next_action, next_follow_at,
                  tags, remark, created_by, created_at) values
  ('00000000-0000-0000-0000-000000000801', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '王小明', '王女士', '13800138000', '三年级', 9,
   'referral', 'converted', 'high', 88, '00000000-0000-0000-0000-000000000203',
   '已完成报名，关注上课反馈', now() + interval '3 days', array['转介绍', '数学'], '试听后当天成交',
   '00000000-0000-0000-0000-000000000203', now() - interval '12 days'),
  ('00000000-0000-0000-0000-000000000802', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '李朵朵', '李女士', '13900139001', '二年级', 8,
   'wecom', 'trial_booked', 'high', 76, '00000000-0000-0000-0000-000000000203',
   '明天试听，提前一天确认到访', (current_date + 1) + time '11:00', array['企微', '数学'], '家长比较关注师资',
   '00000000-0000-0000-0000-000000000203', now() - interval '6 days'),
  ('00000000-0000-0000-0000-000000000803', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '张乐乐', '张先生', '13700137002', '四年级', 10,
   'campaign', 'contacted', 'high', 80, '00000000-0000-0000-0000-000000000204',
   '本周内约试听', current_date + time '16:00', array['活动'], '已电话沟通，家长想比较两家',
   '00000000-0000-0000-0000-000000000204', now() - interval '4 days'),
  ('00000000-0000-0000-0000-000000000804', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '陈果果', '陈女士', '13600136003', '一年级', 7,
   'walk_in', 'trial_done', 'high', 90, '00000000-0000-0000-0000-000000000203',
   '试听反馈很好，推进签约', current_date + time '17:30', array['到店', '编程'], '家长认可课程体系',
   '00000000-0000-0000-0000-000000000203', now() - interval '9 days'),
  ('00000000-0000-0000-0000-000000000805', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '刘一诺', '刘先生', '13500135004', '三年级', 9,
   'phone', 'new', 'medium', 55, '00000000-0000-0000-0000-000000000204',
   '首次回访', current_date + time '14:00', array['电话'], '仅留了电话',
   '00000000-0000-0000-0000-000000000204', now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000000806', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '赵小满', '赵女士', '13400134005', '二年级', 8,
   'other', 'lost', 'low', 20, '00000000-0000-0000-0000-000000000203',
   null, null, array['价格敏感'], '已报其他机构',
   '00000000-0000-0000-0000-000000000203', now() - interval '8 days'),
  ('00000000-0000-0000-0000-000000000807', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '孙可', '孙先生', '13300133006', '五年级', 11,
   'referral', 'converted', 'high', 95, '00000000-0000-0000-0000-000000000204',
   '已报名编程课', now() + interval '5 days', array['转介绍', '编程'], '成交价 6800',
   '00000000-0000-0000-0000-000000000204', now() - interval '10 days'),
  ('00000000-0000-0000-0000-000000000808', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '周糖', '周女士', '13200132007', '幼儿园大班', 5,
   'wecom', 'new', 'medium', 50, null,
   '待认领后首次联系', current_date + time '18:00', array['公海'], '夜间咨询，尚未分配',
   '00000000-0000-0000-0000-000000000202', now() - interval '3 hours')
on conflict (id) do nothing;

insert into lead_profile (lead_id, org_id, ai_summary, intent_score, intent_curve, parent_persona, tags) values
  ('00000000-0000-0000-0000-000000000802', '00000000-0000-0000-0000-000000000001',
   '家长关注师资稳定性与小班人数，倾向周末试听，决策周期约一周。',
   76,
   '[{"date":"2026-12-06","score":45},{"date":"2026-12-09","score":58},{"date":"2026-12-12","score":76}]'::jsonb,
   '{"persona":"谨慎比较型","concerns":["师资","班级人数"],"preferredTime":"周末上午"}'::jsonb,
   array['高意向', '数学']),
  ('00000000-0000-0000-0000-000000000804', '00000000-0000-0000-0000-000000000001',
   '已到店试听，孩子体验积极，家长主要关心接送时间与费用分期。',
   90,
   '[{"date":"2026-12-01","score":60},{"date":"2026-12-07","score":82},{"date":"2026-12-12","score":90}]'::jsonb,
   '{"persona":"体验驱动型","concerns":["接送","分期"],"preferredTime":"工作日晚间"}'::jsonb,
   array['待签约', '编程'])
on conflict (lead_id) do nothing;

insert into lead_followup (id, org_id, lead_id, user_id, channel, content, created_at) values
  ('00000000-0000-0000-0000-000000000901', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000802', '00000000-0000-0000-0000-000000000203', 'wecom',
   '已加企微，确认周日上午试听，家长问了班级人数。', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000000902', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000804', '00000000-0000-0000-0000-000000000203', 'call',
   '试听后电话回访，家长对课程满意，等待发分期方案。', now() - interval '1 day')
on conflict (id) do nothing;

-- ---------------------------- 试听 ----------------------------------------
insert into trial (id, org_id, campus_id, lead_id, student_name, parent_name, parent_phone,
                   course_id, teacher_id, consultant_id, scheduled_at, status, result_note,
                   invite_token, invite_sent_at, created_by) values
  ('00000000-0000-0000-0000-000000001001', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000802',
   '李朵朵', '李女士', '13900139001',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000205',
   '00000000-0000-0000-0000-000000000203',
   (current_date + 1) + time '15:00', 'booked', null,
   'inv_demo_lee_001', now() - interval '1 day', '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000001002', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000804',
   '陈果果', '陈女士', '13600136003',
   '00000000-0000-0000-0000-000000000602', '00000000-0000-0000-0000-000000000205',
   '00000000-0000-0000-0000-000000000203',
   (current_date - 1) + time '10:00', 'attended', '孩子体验积极，家长关注分期方案',
   'inv_demo_chen_001', now() - interval '2 days', '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000001003', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000801',
   '王小明', '王女士', '13800138000',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000205',
   '00000000-0000-0000-0000-000000000203',
   (current_date - 5) + time '16:00', 'converted', '试听当天报名',
   'inv_demo_wang_001', now() - interval '6 days', '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000001004', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000803',
   '张乐乐', '张先生', '13700137002',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000205',
   '00000000-0000-0000-0000-000000000204',
   (current_date - 2) + time '11:00', 'no_show', '家长临时有事未到',
   'inv_demo_zhang_001', now() - interval '3 days', '00000000-0000-0000-0000-000000000204')
on conflict (id) do nothing;

-- ---------------------------- 学员 ----------------------------------------
insert into student (id, org_id, campus_id, name, gender, birthday, parent_name, parent_phone,
                     parent_user_id, lead_id, source_trial_id, class_group_id, status,
                     enrolled_at, balance) values
  ('00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '王小明', 'male', '2017-05-12', '王女士', '13800138000',
   '00000000-0000-0000-0000-000000000206', '00000000-0000-0000-0000-000000000801',
   '00000000-0000-0000-0000-000000001003', '00000000-0000-0000-0000-000000000701',
   'active', current_date - 5, 4800.00),
  ('00000000-0000-0000-0000-000000001102', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '孙可', 'male', '2015-09-03', '孙先生', '13300133006',
   null, '00000000-0000-0000-0000-000000000807', null, null,
   'active', current_date - 7, 6800.00),
  ('00000000-0000-0000-0000-000000001103', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '郑多多', 'female', '2018-03-21', '郑女士', '13100131008',
   null, null, null, '00000000-0000-0000-0000-000000000701',
   'active', current_date - 40, 2400.00)
on conflict (id) do nothing;

-- ---------------------------- 学员点评 ------------------------------------
insert into student_comment (id, org_id, student_id, trial_id, teacher_id, kind, score, content, visible_to_parent, created_at) values
  ('00000000-0000-0000-0000-000000001401', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', null, '00000000-0000-0000-0000-000000000205', 'class', 5,
   '王小明本周课堂专注度很好，应用题思路清晰，建议每天练习 10 分钟口算。', true, now() - interval '1 day'),
  ('00000000-0000-0000-0000-000000001402', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', null, '00000000-0000-0000-0000-000000000205', 'general', 4,
   '孙可编程课动手能力强，变量命名需要更规范，下次课会单独辅导。', true, now() - interval '2 days')
on conflict (id) do nothing;

-- ---------------------------- 任务 ----------------------------------------
insert into task (id, org_id, campus_id, title, description, type, priority, status,
                  assignee_user_id, creator_user_id, due_at, result_note) values
  ('00000000-0000-0000-0000-000000001201', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '跟进 5 条新线索并完成首次联系',
   '优先处理高意向线索，公海线索先认领再联系。', 'followup', 'high', 'pending',
   '00000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000202',
   current_date + time '18:00', null),
  ('00000000-0000-0000-0000-000000001202', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '回访昨日试听未到访家长',
   '张乐乐家长未到访，确认原因并重新邀约。', 'trial_invite', 'high', 'pending',
   '00000000-0000-0000-0000-000000000203', '00000000-0000-0000-0000-000000000202',
   (current_date - 1) + time '18:00', null),
  ('00000000-0000-0000-0000-000000001203', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '提交本周学情反馈',
   '趣味数学 A 班 2 名学员的周反馈。', 'ops', 'medium', 'in_progress',
   '00000000-0000-0000-0000-000000000205', '00000000-0000-0000-0000-000000000202',
   current_date + time '20:00', null),
  ('00000000-0000-0000-0000-000000001204', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '整理 12 月招生报表',
   '按校区汇总线索、试听、签约。', 'report', 'medium', 'done',
   '00000000-0000-0000-0000-000000000204', '00000000-0000-0000-0000-000000000202',
   (current_date - 2) + time '18:00', '已提交，见报表快照')
on conflict (id) do nothing;

-- 事件流无业务唯一键，用 not exists 保证重复执行不产生重复事件
insert into task_event (org_id, task_id, actor_id, event, detail)
select '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000001201'::uuid,
       '00000000-0000-0000-0000-000000000202'::uuid, 'created', '{"via":"agent"}'::jsonb
where not exists (select 1 from task_event
                  where task_id = '00000000-0000-0000-0000-000000001201'
                    and event = 'created');

insert into task_event (org_id, task_id, actor_id, event, detail)
select '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000001204'::uuid,
       '00000000-0000-0000-0000-000000000202'::uuid, 'created', '{"via":"agent"}'::jsonb
where not exists (select 1 from task_event
                  where task_id = '00000000-0000-0000-0000-000000001204'
                    and event = 'created');

insert into task_event (org_id, task_id, actor_id, event, detail)
select '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000001204'::uuid,
       '00000000-0000-0000-0000-000000000204'::uuid, 'completed', '{"note":"已提交"}'::jsonb
where not exists (select 1 from task_event
                  where task_id = '00000000-0000-0000-0000-000000001204'
                    and event = 'completed');

-- ---------------------------- 审计样例 ------------------------------------
-- 审计表 append-only，重复执行时用 request_id 做存在性判断
insert into audit_log (org_id, actor_user_id, actor_role, request_id, action, resource_type,
                       resource_id, decision, reason, after, created_at)
select '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000203'::uuid,
       'consultant', 'seed-req-001', 'lead.search', 'lead', null, 'allow', 'scope=own',
       '{"count":3,"filter":"intention=high"}'::jsonb, now() - interval '2 hours'
where not exists (select 1 from audit_log where request_id = 'seed-req-001');

insert into audit_log (org_id, actor_user_id, actor_role, request_id, action, resource_type,
                       resource_id, decision, reason, after, created_at)
select '00000000-0000-0000-0000-000000000001'::uuid, '00000000-0000-0000-0000-000000000203'::uuid,
       'consultant', 'seed-req-002', 'report.business_summary', 'report', null, 'deny',
       'missing permission report:read', null, now() - interval '90 minutes'
where not exists (select 1 from audit_log where request_id = 'seed-req-002');

-- ---------------------------- 课时账户 / 考勤 / 课消 / 补课 ----------------
insert into student_course (id, org_id, student_id, course_id, class_group_id,
                            total_lessons, used_lessons, remaining_lessons, expires_at, status) values
  ('00000000-0000-0000-0000-000000001501', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000601',
   '00000000-0000-0000-0000-000000000701', 30, 5, 25, current_date + 120, 'active'),
  ('00000000-0000-0000-0000-000000001502', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', '00000000-0000-0000-0000-000000000602',
   null, 40, 0, 40, current_date + 180, 'active'),
  ('00000000-0000-0000-0000-000000001503', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001103', '00000000-0000-0000-0000-000000000601',
   '00000000-0000-0000-0000-000000000701', 20, 2, 18, current_date + 60, 'active')
on conflict (id) do nothing;

-- 昨天已上完的一节课，用于考勤/课消历史
insert into class_schedule (id, org_id, campus_id, class_group_id, course_id, teacher_id,
                            start_at, end_at, room, status, note, created_by) values
  ('00000000-0000-0000-0000-000000001303', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000000205',
   ((current_date - 1) + time '15:00'), ((current_date - 1) + time '16:00'), '金水 A101', 'done',
   '上一次课：分数应用题', '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

insert into class_attendance (id, org_id, campus_id, class_group_id, class_schedule_id, student_id,
                              teacher_id, class_date, status, lesson_units, note, created_by) values
  ('00000000-0000-0000-0000-000000001601', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000001303', '00000000-0000-0000-0000-000000001101',
   '00000000-0000-0000-0000-000000000205', current_date - 1, 'present', 1, '课堂表现积极',
   '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000001602', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000001303', '00000000-0000-0000-0000-000000001103',
   '00000000-0000-0000-0000-000000000205', current_date - 1, 'leave', 1, '家长提前请假',
   '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

insert into lesson_consumption (id, org_id, student_id, student_course_id, attendance_id, schedule_id,
                                lessons, type, note, created_by, created_at) values
  ('00000000-0000-0000-0000-000000001701', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000001501',
   '00000000-0000-0000-0000-000000001601', '00000000-0000-0000-0000-000000001303',
   1, 'normal', '到场扣课 1 课时', '00000000-0000-0000-0000-000000000205', now() - interval '1 day')
on conflict (id) do nothing;

insert into makeup_lesson (id, org_id, student_id, attendance_id, class_group_id, status, scheduled_at, note, created_by) values
  ('00000000-0000-0000-0000-000000001801', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001103', '00000000-0000-0000-0000-000000001602',
   '00000000-0000-0000-0000-000000000701', 'pending', null, '请假自动生成，待安排补课',
   '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

-- ---------------------------- 收费项目 / 账单 / 收款 ------------------------
insert into charge_item (id, org_id, name, category, amount, lessons, status) values
  ('00000000-0000-0000-0000-000000001901', '00000000-0000-0000-0000-000000000001', '趣味数学 30 课时包', '学科', 4800.00, 30, 'active'),
  ('00000000-0000-0000-0000-000000001902', '00000000-0000-0000-0000-000000000001', '少儿编程 40 课时包', '素质', 6800.00, 40, 'active'),
  ('00000000-0000-0000-0000-000000001903', '00000000-0000-0000-0000-000000000001', '英语口语 20 课时包', '学科', 5200.00, 20, 'active')
on conflict (id) do nothing;

insert into finance_bill (id, org_id, student_id, title, amount_due, amount_paid, status, due_date,
                          period_start, period_end, created_by) values
  ('00000000-0000-0000-0000-000000002001', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '趣味数学 30 课时学费', 4800.00, 4800.00, 'paid',
   current_date + 7, current_date - 5, current_date + 120, '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000002002', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', '少儿编程 40 课时学费', 6800.00, 3000.00, 'partial',
   current_date - 3, current_date - 7, current_date + 180, '00000000-0000-0000-0000-000000000204'),
  ('00000000-0000-0000-0000-000000002003', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001103', '趣味数学 20 课时补费', 2400.00, 0.00, 'unpaid',
   current_date - 5, current_date - 40, current_date + 60, '00000000-0000-0000-0000-000000000203')
on conflict (id) do nothing;

insert into payment (id, org_id, student_id, bill_id, direction, amount, method, paid_at, operator_id, note) values
  ('00000000-0000-0000-0000-000000002101', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000002001', 'receipt',
   4800.00, 'wechat', now() - interval '5 days', '00000000-0000-0000-0000-000000000203', '报名当天全额收款'),
  ('00000000-0000-0000-0000-000000002102', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', '00000000-0000-0000-0000-000000002002', 'receipt',
   3000.00, 'bank', now() - interval '6 days', '00000000-0000-0000-0000-000000000204', '首期款，余款月底前结清')
on conflict (id) do nothing;

-- ---------------------------- 合同 / 模板 ----------------------------------
insert into contract_template (id, org_id, name, content, version, is_active) values
  ('00000000-0000-0000-0000-000000002201', '00000000-0000-0000-0000-000000000001',
   '中小学生课程培训服务合同',
   '甲方（机构）：启明教育；乙方（家长）：{parentName}；学员：{studentName}。课程：{courseName}，总课时 {totalLessons}，总金额 {totalAmount} 元。预收费不超过 3 个月或 60 课时。', 'v1', true)
on conflict (id) do nothing;

insert into student_contract (id, org_id, student_id, template_id, title, total_amount, total_lessons,
                             start_date, end_date, status, signed_at, signed_by, terms, created_by) values
  ('00000000-0000-0000-0000-000000002301', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000002201',
   '王小明 · 趣味数学培训合同', 4800.00, 30, current_date - 5, current_date + 85, 'signed',
   now() - interval '5 days', '王女士', '预收费 30 课时，期限 90 天，符合合规要求。',
   '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000002302', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', '00000000-0000-0000-0000-000000002201',
   '孙可 · 少儿编程培训合同', 6800.00, 40, current_date - 70, current_date + 20, 'signed',
   now() - interval '70 days', '孙先生', '预收费 40 课时，合同即将到期，需提醒续费。',
   '00000000-0000-0000-0000-000000000204')
on conflict (id) do nothing;

insert into notification (id, org_id, user_id, kind, title, body, payload, channel, status, dedupe_key) values
  ('00000000-0000-0000-0000-000000002401', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000206', 'system', '王小明剩余课时提醒', '趣味数学剩余 25 课时，合同有效期至本季度末。',
   '{"studentId":"00000000-0000-0000-0000-000000001101","remainingLessons":25}'::jsonb, 'in_app', 'sent',
   'seed:parent:course-reminder'),
  ('00000000-0000-0000-0000-000000002402', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000202', 'contract_expiry', '合同到期提醒', '孙可的少儿编程合同将在 20 天后到期，请安排续费沟通。',
   '{"studentId":"00000000-0000-0000-0000-000000001102","contractId":"00000000-0000-0000-0000-000000002302"}'::jsonb, 'in_app', 'sent',
   'seed:principal:contract-expiry')
on conflict (id) do nothing;

-- ============================================================================
-- 第二批演示数据：增长 / 教学 / 财务订单 / 多校区 / 开放平台
-- ============================================================================

-- 渠道归因回填（历史线索按来源映射渠道）
update lead set channel = case source
  when 'referral' then 'referral'
  when 'wecom' then 'wecom'
  when 'campaign' then 'campaign'
  when 'walk_in' then 'walk_in'
  when 'phone' then 'phone'
  else 'other' end
where channel = 'other';

-- 第二校区学员与班级
insert into class_group (id, org_id, campus_id, course_id, name, teacher_id, capacity, enrolled_count) values
  ('00000000-0000-0000-0000-000000000703', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000603', '英语口语 郑东班',
   '00000000-0000-0000-0000-000000000205', 10, 1)
on conflict (id) do nothing;

insert into class_schedule (id, org_id, campus_id, class_group_id, course_id, teacher_id,
                            start_at, end_at, room, status, note, created_by) values
  ('00000000-0000-0000-0000-000000001304', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000102', '00000000-0000-0000-0000-000000000703',
   '00000000-0000-0000-0000-000000000603', '00000000-0000-0000-0000-000000000205',
   ((current_date + 2) + time '14:00'), ((current_date + 2) + time '15:00'), '郑东 C301', 'scheduled',
   '郑东校区英语课', '00000000-0000-0000-0000-000000000202')
on conflict (id) do nothing;

insert into student (id, org_id, campus_id, name, gender, birthday, parent_name, parent_phone,
                     parent_user_id, class_group_id, status, enrolled_at, balance) values
  ('00000000-0000-0000-0000-000000001104', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000102', '林小满', 'female', '2016-08-18', '林女士', '13000130009',
   null, '00000000-0000-0000-0000-000000000703', 'active', current_date - 15, 5200.00)
on conflict (id) do nothing;

insert into student_course (id, org_id, student_id, course_id, class_group_id,
                            total_lessons, used_lessons, remaining_lessons, expires_at, status) values
  ('00000000-0000-0000-0000-000000001504', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001104', '00000000-0000-0000-0000-000000000603',
   '00000000-0000-0000-0000-000000000703', 20, 2, 18, current_date + 90, 'active')
on conflict (id) do nothing;

-- 招生活动
insert into campaign (id, org_id, campus_id, name, slug, template_key, campaign_type, course_id,
                      price, original_price, quota, joined, starts_at, ends_at, status, settings, created_by) values
  ('00000000-0000-0000-0000-000000003001', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '春季趣味数学试听周', 'spring-math-trial', 'trial_class', 'template',
   '00000000-0000-0000-0000-000000000601', 0, 199, 30, 12, current_date - 3, current_date + 20, 'active',
   '{"headline":"0 元试听 1 节趣味数学","bullets":["小班 6 人","课后学情反馈","到店礼包"]}'::jsonb,
   '00000000-0000-0000-0000-000000000202'),
  ('00000000-0000-0000-0000-000000003002', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '编程 3 人拼团立减 1000', 'coding-group-buy', 'group_buy', 'group_buy',
   '00000000-0000-0000-0000-000000000602', 5800, 6800, 3, 1, current_date - 5, current_date + 15, 'active',
   '{"groupSize":3,"reward":"团长额外赠 2 课时"}'::jsonb, '00000000-0000-0000-0000-000000000202'),
  ('00000000-0000-0000-0000-000000003003', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '老带新推荐有礼', 'referral-2026', 'referral', 'limited',
   null, 0, 0, 100, 6, current_date - 10, current_date + 60, 'active',
   '{"rewardAmount":200,"rewardNote":"推荐报名成功奖励 200 元课时抵扣"}'::jsonb,
   '00000000-0000-0000-0000-000000000202')
on conflict (id) do nothing;

insert into referral (id, org_id, referrer_student_id, code, invitee_lead_id, invitee_student_id,
                      status, reward_amount, reward_status, created_at) values
  ('00000000-0000-0000-0000-000000003101', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', 'WXM8R', '00000000-0000-0000-0000-000000000802', null,
   'registered', 200, 'pending', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000003102', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', 'SK2026', '00000000-0000-0000-0000-000000000801',
   '00000000-0000-0000-0000-000000001101', 'enrolled', 200, 'settled', now() - interval '12 days')
on conflict (id) do nothing;

insert into call_log (id, org_id, lead_id, user_id, phone, direction, duration_sec, result, note, created_at) values
  ('00000000-0000-0000-0000-000000003201', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000803', '00000000-0000-0000-0000-000000000204',
   '13700137002', 'outbound', 185, 'connected', '家长在比较两家机构，约定周末到店', now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000003202', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000805', '00000000-0000-0000-0000-000000000204',
   '13500135004', 'outbound', 0, 'no_answer', '首次未接，稍后再拨', now() - interval '1 day')
on conflict (id) do nothing;

-- 学员状态 / 标签 / 转班
insert into student_status_log (id, org_id, student_id, from_status, to_status, reason, created_by, created_at) values
  ('00000000-0000-0000-0000-000000003301', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', 'paused', 'active', '家长确认继续上课', '00000000-0000-0000-0000-000000000202',
   now() - interval '20 days')
on conflict (id) do nothing;

insert into student_tag (org_id, student_id, tag, created_by) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000001101', '高潜力', '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000001101', '数学', '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000001103', '需关注', '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000001102', '编程', '00000000-0000-0000-0000-000000000205')
on conflict (student_id, tag) do nothing;

insert into transfer_record (id, org_id, student_id, from_class_group_id, to_class_group_id,
                             price_diff, status, created_by, created_at) values
  ('00000000-0000-0000-0000-000000003501', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001103', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000000702', 2000, 'done', '00000000-0000-0000-0000-000000000202',
   now() - interval '8 days')
on conflict (id) do nothing;

insert into schedule_change (id, org_id, schedule_id, change_type, from_start_at, to_start_at, reason, created_by) values
  ('00000000-0000-0000-0000-000000003601', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001302', 'reschedule',
   ((current_date + 1) + time '10:00'), ((current_date + 1) + time '10:30'), '教室临时占用，延后半小时',
   '00000000-0000-0000-0000-000000000202')
on conflict (id) do nothing;

insert into arrival_event (id, org_id, student_id, schedule_id, event, source, occurred_at) values
  ('00000000-0000-0000-0000-000000003701', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000001301', 'arrive', 'self',
   now() - interval '1 hour')
on conflict (id) do nothing;

-- 教案 / 作业 / 测评 / 题库
insert into lesson_plan (id, org_id, course_id, title, content, tags, created_by) values
  ('00000000-0000-0000-0000-000000003801', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '分数应用题：画线段图',
   '目标：理解单位 1；步骤：读题→画图→列式→验算；课堂练习 6 题；分层作业 A/B 两组。',
   array['分数', '应用题', '三年级'], '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000003802', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000602', '编程入门：变量与循环',
   '目标：认识变量；用循环画正方形；课堂项目：改造小画板；易错点：缩进与条件边界。',
   array['编程', '循环', '入门'], '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

insert into homework (id, org_id, campus_id, class_group_id, course_id, schedule_id, title, content, due_at, status, created_by) values
  ('00000000-0000-0000-0000-000000003901', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000000601', '00000000-0000-0000-0000-000000001303',
   '分数应用题练习', '完成练习册 P32-P33，拍照上传，重点写清线段图。',
   (current_date + 2) + time '20:00', 'open', '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000003902', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000101', '00000000-0000-0000-0000-000000000701',
   '00000000-0000-0000-0000-000000000601', null,
   '口算每日一练', '每天 10 分钟口算，家长签字。',
   (current_date + 5) + time '20:00', 'open', '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

insert into homework_submission (id, org_id, homework_id, student_id, content, status, score, feedback,
                                  submitted_at, graded_at, graded_by) values
  ('00000000-0000-0000-0000-000000004001', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000003901', '00000000-0000-0000-0000-000000001101',
   '已完成 P32-P33，线段图见附件。', 'graded', 92, '线段图规范，第 5 题单位换算再检查一次。',
   now() - interval '1 day', now() - interval '20 hours', '00000000-0000-0000-0000-000000000205')
on conflict (homework_id, student_id) do nothing;

insert into assessment (id, org_id, student_id, course_id, title, score, full_score, weak_points, report, created_by) values
  ('00000000-0000-0000-0000-000000004101', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000601',
   '12 月学情测评', 86, 100, '分数单位换算、应用题审题',
   '整体掌握良好；分数单位换算错误 2 题，应用题漏看条件 1 题。建议每天 10 分钟口算 + 每周 2 道线段图题。',
   '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

insert into question (id, org_id, course_id, knowledge_point, qtype, content, answer, difficulty, created_by) values
  ('00000000-0000-0000-0000-000000004201', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '分数应用题', 'solve',
   '一根绳子长 12 米，用去 1/3，还剩多少米？', '8 米', 2, '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000004202', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '分数应用题', 'solve',
   '一本书第一天看了 1/4，第二天看了 1/3，两天共看全书的几分之几？', '7/12', 3, '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000004203', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '单位换算', 'choice',
   '3/4 小时等于多少分钟？A. 30 B. 45 C. 50 D. 75', 'B', 2, '00000000-0000-0000-0000-000000000205'),
  ('00000000-0000-0000-0000-000000004204', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000602', '循环', 'fill',
   'for i in range(3): print(i) 会输出几行？', '3 行', 1, '00000000-0000-0000-0000-000000000205')
on conflict (id) do nothing;

-- 收费方案 / 订单 / 退费 / 收据
insert into charge_plan (id, org_id, course_id, name, mode, price, lessons, months, status) values
  ('00000000-0000-0000-0000-000000004301', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '趣味数学 30 课时包', 'lesson_package', 4800, 30, 0, 'active'),
  ('00000000-0000-0000-0000-000000004302', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000601', '趣味数学季度班', 'period', 5200, 24, 3, 'active'),
  ('00000000-0000-0000-0000-000000004303', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000602', '少儿编程 40 课时包', 'lesson_package', 6800, 40, 0, 'active')
on conflict (id) do nothing;

insert into enrollment_order (id, org_id, student_id, course_id, plan_id, title, amount,
                              discount_amount, final_amount, paid_amount, status, discount_label, bill_id, created_by) values
  ('00000000-0000-0000-0000-000000004401', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000601',
   '00000000-0000-0000-0000-000000004301', '王小明报名趣味数学', 4800, 0, 4800, 4800, 'paid',
   null, '00000000-0000-0000-0000-000000002001', '00000000-0000-0000-0000-000000000203'),
  ('00000000-0000-0000-0000-000000004402', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001102', '00000000-0000-0000-0000-000000000602',
   '00000000-0000-0000-0000-000000004303', '孙可报名少儿编程', 6800, 680, 6120, 3000, 'partial',
   '老生 9 折', '00000000-0000-0000-0000-000000002002', '00000000-0000-0000-0000-000000000204'),
  ('00000000-0000-0000-0000-000000004403', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001104', '00000000-0000-0000-0000-000000000603',
   null, '林小满报名英语口语', 5200, 0, 5200, 5200, 'paid', null, null,
   '00000000-0000-0000-0000-000000000202')
on conflict (id) do nothing;

insert into refund_request (id, org_id, student_id, bill_id, order_id, amount, reason, status,
                            requested_by, approved_by, decided_at) values
  ('00000000-0000-0000-0000-000000004501', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001103', '00000000-0000-0000-0000-000000002003',
   null, 1200, '学员搬家，申请退剩余课时', 'pending',
   '00000000-0000-0000-0000-000000000203', null, null)
on conflict (id) do nothing;

insert into receipt (id, org_id, payment_id, student_id, no, rtype, amount, status) values
  ('00000000-0000-0000-0000-000000004601', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000002101', '00000000-0000-0000-0000-000000001101',
   'RC20261215001', 'receipt', 4800, 'issued')
on conflict (id) do nothing;

insert into approval_request (id, org_id, campus_id, rtype, payload, status, requested_by) values
  ('00000000-0000-0000-0000-000000004701', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000102', 'refund',
   '{"studentId":"00000000-0000-0000-0000-000000001104","amount":800,"reason":"校区提交的退费需集团审批"}'::jsonb,
   'pending_group', '00000000-0000-0000-0000-000000000203')
on conflict (id) do nothing;

-- 家校互动
insert into parent_message (id, org_id, student_id, parent_user_id, direction, content, status, replied_by, created_at) values
  ('00000000-0000-0000-0000-000000004801', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000206', 'inbound',
   '老师您好，孩子这周作业有点多，能否调整一下？', 'replied', '00000000-0000-0000-0000-000000000205',
   now() - interval '2 days'),
  ('00000000-0000-0000-0000-000000004802', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000000206', 'outbound',
   '已调整作业量，保留口算 10 分钟，感谢反馈。', 'closed', '00000000-0000-0000-0000-000000000205',
   now() - interval '1 day')
on conflict (id) do nothing;

insert into leave_request (id, org_id, student_id, schedule_id, reason, status, decided_by, decided_at) values
  ('00000000-0000-0000-0000-000000004901', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000001101', '00000000-0000-0000-0000-000000001301',
   '孩子发烧，请假一次', 'pending', null, null)
on conflict (id) do nothing;

-- 开放平台 / 集成
insert into api_key (id, org_id, name, key_prefix, key_hash, scopes, rate_limit, status, created_by) values
  ('00000000-0000-0000-0000-000000005001', '00000000-0000-0000-0000-000000000001',
   '演示开放平台 Key', 'va_demo', 'c47e5ecc2dc6602d545baf047383b0768a9325d5f0a176fa636e7ed2114d368e',
   array['lead:read', 'lead:write', 'student:read', 'schedule:read', 'order:read', 'order:write', 'lesson:read', 'lesson:write'], 600, 'active',
   '00000000-0000-0000-0000-000000000201')
on conflict (id) do nothing;

insert into webhook_subscription (id, org_id, url, events, secret, status) values
  ('00000000-0000-0000-0000-000000005101', '00000000-0000-0000-0000-000000000001',
   'https://example.com/hooks/va', array['lead.created', 'payment.received', 'contract.signed'], 'demo-secret', 'active'),
  ('00000000-0000-0000-0000-000000005102', '00000000-0000-0000-0000-000000000001',
   'self://webhook-echo', array['lead.created', 'trial.created', 'attendance.marked', 'comment.created', 'payment.received',
     'contract.signed', 'schedule.rescheduled', 'schedule.cancelled', 'schedule.campus_changed', 'task.created',
     'referral.created', 'student.converted', 'homework.created'], 'echo-secret', 'active')
on conflict (id) do nothing;

insert into plan_campus_price (org_id, plan_id, campus_id, price, note) values
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000004301', '00000000-0000-0000-0000-000000000101', 4800, '集团基准价'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000004301', '00000000-0000-0000-0000-000000000102', 4980, '郑东校区场地成本上浮 180'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000004303', '00000000-0000-0000-0000-000000000101', 6800, '集团基准价'),
  ('00000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-000000004303', '00000000-0000-0000-0000-000000000102', 7000, '郑东校区场地成本上浮 200')
on conflict (plan_id, campus_id) do nothing;

insert into webhook_delivery (id, org_id, subscription_id, event, payload, status, attempts, last_error, created_at) values
  ('00000000-0000-0000-0000-000000005201', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000005101', 'payment.received',
   '{"studentName":"王小明","amount":4800}'::jsonb, 'failed', 2, 'connection refused', now() - interval '2 hours')
on conflict (id) do nothing;

insert into integration_config (id, org_id, provider, config, status) values
  ('00000000-0000-0000-0000-000000005301', '00000000-0000-0000-0000-000000000001', 'douyin',
   '{"appId":"demo-douyin","secret":"demo-secret","webhookToken":"demo-channel-token"}'::jsonb, 'enabled'),
  ('00000000-0000-0000-0000-000000005302', '00000000-0000-0000-0000-000000000001', 'classin',
   '{"schoolId":"demo-school","apiBase":"https://api.classin.com","status":"sandbox"}'::jsonb, 'enabled')
on conflict (id) do nothing;

insert into wecom_config (org_id, corp_id, agent_id, secret, status) values
  ('00000000-0000-0000-0000-000000000001', 'ww_demo_corp', '1000002', 'demo-wecom-secret', 'enabled')
on conflict (org_id) do nothing;

insert into wechat_notify_log (id, org_id, user_id, template, payload, status) values
  ('00000000-0000-0000-0000-000000005401', '00000000-0000-0000-0000-000000000001',
   '00000000-0000-0000-0000-000000000206', 'attendance_arrived',
   '{"studentName":"王小明","time":"15:00"}'::jsonb, 'simulated')
on conflict (id) do nothing;

insert into payroll_period (id, org_id, month, teacher_id, lessons, amount, status) values
  ('00000000-0000-0000-0000-000000005601', '00000000-0000-0000-0000-000000000001',
   to_char(current_date, 'YYYY-MM'), '00000000-0000-0000-0000-000000000205', 18, 2880, 'draft')
on conflict (id) do nothing;

insert into schema_migration (version) values ('0002_seed_demo') on conflict do nothing;

commit;
