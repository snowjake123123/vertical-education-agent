import { describe, expect, it } from 'vitest';
import {
  extractPhone,
  normalizePhone,
  normalizeDateTime,
  parsePeriod,
  priorityFromText,
  statusFromText,
  trialResultFromText,
} from './normalizers';

// 2026-12-14 10:00（东八区），周一
const NOW = new Date('2026-12-14T02:00:00.000Z');

describe('normalizePhone / extractPhone', () => {
  it('清洗分隔符后校验手机号', () => {
    expect(normalizePhone('138 0000 0003')).toBe('13800000003');
    expect(normalizePhone('138-0000-0003')).toBe('13800000003');
    expect(normalizePhone('12345')).toBeNull();
  });

  it('从整句自然语言中抽取手机号', () => {
    expect(extractPhone('电话13500135005，明天来试听')).toBe('13500135005');
    expect(extractPhone('+86 13800000004')).toBe('13800000004');
    expect(extractPhone('没有号码')).toBeNull();
  });
});

describe('normalizeDateTime', () => {
  it('明天上午 10 点', () => {
    expect(normalizeDateTime('明天上午10点', NOW)).toEqual({
      iso: '2026-12-15T10:00:00+08:00',
      hasDay: true,
      hasTime: true,
    });
  });

  it('12 月 15 日 15:00', () => {
    expect(normalizeDateTime('12月15日 15:00', NOW)?.iso).toBe('2026-12-15T15:00:00+08:00');
  });

  it('周五下午 3 点半', () => {
    expect(normalizeDateTime('周五下午3点半', NOW)?.iso).toBe('2026-12-18T15:30:00+08:00');
  });

  it('仅说今晚时默认 19:00', () => {
    expect(normalizeDateTime('今天晚上', NOW)?.iso).toBe('2026-12-14T19:00:00+08:00');
  });
});

describe('parsePeriod', () => {
  it('默认本月', () => {
    expect(parsePeriod('看看情况', NOW)).toMatchObject({ start: '2026-12-01', end: '2026-12-31' });
  });
  it('指定 12 月', () => {
    expect(parsePeriod('12月招生报表', NOW)).toMatchObject({ start: '2026-12-01', end: '2026-12-31', label: '2026年12月' });
  });
  it('上月跨年', () => {
    expect(parsePeriod('上月', new Date('2026-01-12T02:00:00.000Z'))).toMatchObject({
      start: '2025-12-01',
      end: '2025-12-31',
    });
  });
  it('本周从周一开始', () => {
    expect(parsePeriod('本周', NOW)).toMatchObject({ start: '2026-12-14', end: '2026-12-20' });
  });
});

describe('文本状态解析', () => {
  it('线索状态', () => {
    expect(statusFromText('这个客户已经联系过了')).toBe('contacted');
    expect(statusFromText('已经报名')).toBe('converted');
  });
  it('试听结果', () => {
    expect(trialResultFromText('人到了，反馈不错')).toBe('attended');
    expect(trialResultFromText('没到访')).toBe('no_show');
    expect(trialResultFromText('取消试听')).toBe('cancelled');
  });
  it('优先级', () => {
    expect(priorityFromText('尽快处理')).toBe('high');
    expect(priorityFromText('普通跟进')).toBe('medium');
  });
});
