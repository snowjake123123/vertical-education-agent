// 共享类型与常量：仅类型与纯常量，无运行时依赖（可打包进浏览器）

export type RoleKey = 'admin' | 'principal' | 'consultant' | 'teacher' | 'parent';
export type Scope = 'org' | 'campus' | 'own' | 'class' | 'self';

export type CardType =
  | 'lead_list'
  | 'lead_profile'
  | 'trial_list'
  | 'trial_created'
  | 'invite_link'
  | 'student_list'
  | 'course_list'
  | 'schedule_list'
  | 'comment_list'
  | 'followup_created'
  | 'attendance_list'
  | 'lesson_balance'
  | 'finance_bill'
  | 'finance_payment'
  | 'finance_reconcile'
  | 'contract_list'
  | 'contract_created'
  | 'makeup_list'
  | 'ops_table'
  | 'ops_alert'
  | 'growth_report'
  | 'report_business'
  | 'task_list'
  | 'task_created'
  | 'task_completed'
  | 'slot_fill'
  | 'confirm'
  | 'permission_denied'
  | 'daily_digest'
  | 'help'
  | 'error';

export interface CardAction {
  id: string;
  label: string;
  kind: 'reply' | 'confirm' | 'cancel' | 'link';
  payload?: { text?: string; actionId?: string; url?: string };
  style?: 'primary' | 'default' | 'danger';
}

export interface CardTableMeta {
  table: string;
  rows: number;
  /** cache_write 表示只写报表缓存等非业务数据，读意图审计时与业务写区分 */
  op: 'read' | 'write' | 'cache_write';
}

export interface CardMeta {
  tables: CardTableMeta[];
  audited: boolean;
  auditId?: string;
  requestId?: string;
  mode?: string;
}

export interface Card<T = Record<string, unknown>> {
  v: '1.0';
  type: 'card';
  cardType: CardType;
  cardId: string;
  title: string;
  subtitle?: string;
  data: T;
  actions?: CardAction[];
  fallbackText: string;
  meta?: CardMeta;
}

export const ROLE_LABELS: Record<RoleKey, string> = {
  admin: '机构管理员',
  principal: '校长',
  consultant: '招生顾问',
  teacher: '老师',
  parent: '家长',
};

export const SCOPE_LABELS: Record<Scope, string> = {
  org: '全机构',
  campus: '所辖校区',
  own: '本人负责',
  class: '本人任教班级',
  self: '本人及子女',
};

export const QUICK_COMMANDS: Record<RoleKey, { label: string; text: string }[]> = {
  consultant: [
    { label: '认领公海', text: '帮我认领 1 条公海线索' },
    { label: '记录跟进', text: '记录一下李朵朵的跟进：已电话沟通，明天来试听' },
    { label: '外呼记录', text: '给李朵朵家长打个电话，没人接' },
    { label: '新线索', text: '新线索：赵小雨，13500135005，三年级' },
    { label: '约试听', text: '明天上午10点给赵小雨安排试听，电话13500135005' },
    { label: '我的任务', text: '我今天有什么任务' },
  ],
  principal: [
    { label: '12月招生报表', text: '出一下12月招生报表，含试听到访和签约' },
    { label: '分派任务', text: '让张三今天跟进5条新线索' },
    { label: '学员分班', text: '把孙可分到趣味数学A班' },
    { label: '今日课表', text: '今天的课表' },
    { label: '点名', text: '给今天的趣味数学A班点名，王小明到了，郑多多请假' },
    { label: '登记收款', text: '收到孙可学费3000元，微信转账' },
    { label: '欠费对账', text: '查一下当前欠费对账' },
    { label: '签合同', text: '给王小明签合同，金额4800，30课时' },
    { label: '创建活动', text: '创建一个春季数学招生活动，0元试听，限额30人' },
    { label: '经营预警', text: '今天有什么经营预警' },
    { label: '布置作业', text: '给趣味数学A班布置作业：练习册P32，后天晚上8点前提交' },
    { label: '报名订单', text: '给孙可下报名订单，编程课6800，老生9折' },
    { label: '调课', text: '把明天的编程课调到大后天下午3点' },
  ],
  admin: [
    { label: '机构线索', text: '机构里所有待认领线索' },
    { label: '新建课程', text: '新建课程：硬笔书法，价格 3600，90 分钟' },
    { label: '新增排课', text: '给趣味数学A班明天下午4点排课，教室 A101' },
    { label: '本月报表', text: '出一下本月招生报表' },
    { label: '财务对账', text: '查一下本月财务对账' },
    { label: '合同到期', text: '查一下即将到期的合同' },
    { label: '创建活动', text: '创建一个编程拼团活动，3人成团，限额3人' },
    { label: '经营预警', text: '今天有什么经营预警' },
    { label: '生成推荐码', text: '给王小明生成转介绍推荐码' },
    { label: '撤销操作', text: '撤销刚才的学籍状态变更' },
    { label: '能力说明', text: '你能做什么' },
  ],
  teacher: [
    { label: '我的课表', text: '我的课表' },
    { label: '点名', text: '给今天的趣味数学A班点名，王小明到了，郑多多请假' },
    { label: '课时余额', text: '查一下王小明剩余课时' },
    { label: '写点评', text: '给王小明写点评：本周表现很好，5 分' },
    { label: '查看点评', text: '看下王小明最近的点评' },
    { label: '布置作业', text: '给趣味数学A班布置作业：练习册P32，后天晚上8点前提交' },
    { label: '写课评', text: '给王小明写一段本周课评' },
    { label: '完成任务', text: '任务完成了，本周反馈已提交' },
  ],
  parent: [
    { label: '我的孩子', text: '查一下我孩子的信息' },
    { label: '孩子考勤', text: '孩子的考勤记录' },
    { label: '剩余课时', text: '孩子还剩多少课时' },
    { label: '缴费记录', text: '孩子的缴费记录' },
    { label: '孩子点评', text: '看下王小明最近的点评' },
    { label: '试听安排', text: '我孩子的试听安排' },
    { label: '作业情况', text: '我孩子的作业情况' },
    { label: '请假记录', text: '我孩子的请假记录' },
  ],
};
