import { isoShanghai, pad2, shanghaiParts } from '../../shared/text';

export function normalizePhone(raw?: string | null): string | null {
  if (!raw) return null;
  const v = String(raw).replace(/[\s-]/g, '');
  return /^1[3-9]\d{9}$/.test(v) ? v : null;
}

/** 从自然语言中抽取手机号 */
export function extractPhone(text: string): string | null {
  const m = text.match(/(?:\+?86[-\s]?)?(1[3-9]\d{9})/);
  return m ? m[1] : null;
}

const WEEK: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 0, 天: 0 };

function addDays(y: number, m: number, d: number, delta: number) {
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + delta);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export interface ParsedTime {
  iso: string;
  hasDay: boolean;
  hasTime: boolean;
}

/** 解析：明天下午3点 / 12月15日 15:00 / 周五上午10点半 / 今天18:00 */
export function normalizeDateTime(raw: string, now = new Date()): ParsedTime | null {
  const text = raw.replace(/\s+/g, ' ');
  const p = shanghaiParts(now);
  let y = p.y;
  let m = p.m;
  let d = p.d;
  let hasDay = false;

  if (/今天|今日/.test(text)) hasDay = true;
  else if (/明天|明日/.test(text)) {
    ({ y, m, d } = addDays(y, m, d, 1));
    hasDay = true;
  } else if (/大后天/.test(text)) {
    ({ y, m, d } = addDays(y, m, d, 3));
    hasDay = true;
  } else if (/后天/.test(text)) {
    ({ y, m, d } = addDays(y, m, d, 2));
    hasDay = true;
  } else {
    const md = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/);
    const dm = text.match(/(\d{1,2})\s*[日号]/);
    const week = text.match(/(?:周|星期)([一二三四五六日天])/);
    if (md) {
      m = Number(md[1]);
      d = Number(md[2]);
      hasDay = true;
    } else if (week) {
      const target = WEEK[week[1]];
      const todayDow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
      let delta = (target - todayDow + 7) % 7;
      if (delta === 0) delta = 7;
      ({ y, m, d } = addDays(y, m, d, delta));
      hasDay = true;
    } else if (dm) {
      d = Number(dm[1]);
      hasDay = true;
    }
  }

  let h = 10;
  let min = 0;
  let hasTime = false;
  const hm = text.match(/(上午|早上|下午|晚上|中午)?\s*(\d{1,2})\s*[点时](半|\d{1,2}\s*分?)?/);
  const colon = text.match(/(上午|下午|晚上)?\s*(\d{1,2}):(\d{2})/);
  if (colon) {
    h = Number(colon[2]);
    min = Number(colon[3]);
    if (colon[1] === '下午' || colon[1] === '晚上') h = h < 12 ? h + 12 : h;
    hasTime = true;
  } else if (hm) {
    h = Number(hm[2]);
    const half = hm[3]?.includes('半');
    min = half ? 30 : Number(hm[3]?.replace(/[^\d]/g, '') || 0);
    if (hm[1] === '下午' || hm[1] === '晚上') h = h < 12 ? h + 12 : h;
    if (hm[1] === '中午' && h < 11) h += 12;
    hasTime = true;
  } else if (/下午/.test(text)) {
    h = 15;
    hasTime = true;
  } else if (/上午|早上/.test(text)) {
    h = 10;
    hasTime = true;
  } else if (/晚上/.test(text)) {
    h = 19;
    hasTime = true;
  }

  return { iso: isoShanghai(y, m, d, h, min), hasDay: hasDay || hasTime, hasTime };
}

export interface Period {
  start: string;
  end: string;
  label: string;
}

function lastDayOfMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

export function parsePeriod(raw: string, now = new Date()): Period {
  const p = shanghaiParts(now);
  const text = raw.replace(/\s+/g, '');
  if (/上月|上个月/.test(text)) {
    let y = p.y;
    let m = p.m - 1;
    if (m === 0) {
      m = 12;
      y -= 1;
    }
    return { start: `${y}-${pad2(m)}-01`, end: `${y}-${pad2(m)}-${pad2(lastDayOfMonth(y, m))}`, label: `${y}年${m}月` };
  }
  if (/本周|这周|这一周/.test(text)) {
    const dow = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    const deltaToMonday = dow === 0 ? -6 : 1 - dow;
    const s = addDays(p.y, p.m, p.d, deltaToMonday);
    const e = addDays(s.y, s.m, s.d, 6);
    return {
      start: `${s.y}-${pad2(s.m)}-${pad2(s.d)}`,
      end: `${e.y}-${pad2(e.m)}-${pad2(e.d)}`,
      label: '本周',
    };
  }
  if (/今天|今日/.test(text)) {
    const day = `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
    return { start: day, end: day, label: '今天' };
  }
  if (/昨天/.test(text)) {
    const d = addDays(p.y, p.m, p.d, -1);
    const day = `${d.y}-${pad2(d.m)}-${pad2(d.d)}`;
    return { start: day, end: day, label: '昨天' };
  }
  const month = text.match(/(\d{1,2})月/);
  if (month) {
    const m = Number(month[1]);
    return { start: `${p.y}-${pad2(m)}-01`, end: `${p.y}-${pad2(m)}-${pad2(lastDayOfMonth(p.y, m))}`, label: `${p.y}年${m}月` };
  }
  return {
    start: `${p.y}-${pad2(p.m)}-01`,
    end: `${p.y}-${pad2(p.m)}-${pad2(lastDayOfMonth(p.y, p.m))}`,
    label: `${p.y}年${p.m}月`,
  };
}

const STATUS_WORDS: Array<[RegExp, string]> = [
  [/已联系|联系过|联系了|已沟通/, 'contacted'],
  [/待试听|已约试听|约了试听/, 'trial_booked'],
  [/已试听|试听完成/, 'trial_done'],
  [/已(?:经)?报名|已转化|成交|报名了/, 'converted'],
  [/流失|放弃|不来了/, 'lost'],
  [/新线索|新的线索/, 'new'],
];

export function statusFromText(text: string): string | null {
  for (const [re, status] of STATUS_WORDS) if (re.test(text)) return status;
  return null;
}

export function intentionFromText(text: string): string | null {
  if (/高意向|高潜|优先跟进/.test(text)) return 'high';
  if (/中意向/.test(text)) return 'medium';
  if (/低意向/.test(text)) return 'low';
  return null;
}

export function priorityFromText(text: string): string {
  if (/加急|尽快|马上|重要|紧急/.test(text)) return 'high';
  if (/不急|低优先/.test(text)) return 'low';
  return 'medium';
}

export function trialResultFromText(text: string): 'attended' | 'no_show' | 'cancelled' | null {
  if (/没到访|未到访|没来|爽约|未到/.test(text)) return 'no_show';
  if (/取消/.test(text)) return 'cancelled';
  if (/到了|到访|试听结束|试听完成|体验很好|反馈不错|反馈很好/.test(text)) return 'attended';
  return null;
}
