export function maskPhone(phone?: string | null): string {
  if (!phone) return '';
  const v = String(phone).replace(/\s|-/g, '');
  if (v.length < 7) return v;
  return `${v.slice(0, 3)}****${v.slice(-4)}`;
}

export function sanitizeDeep<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => sanitizeDeep(v)) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (typeof v === 'string' && /phone/i.test(k)) out[k] = maskPhone(v);
      else out[k] = sanitizeDeep(v);
    }
    return out as unknown as T;
  }
  return value;
}

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** 固定东八区（无夏令时），返回 Asia/Shanghai 的“墙上时间” */
export function shanghaiParts(date = new Date()): { y: number; m: number; d: number; h: number; min: number } {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map((p) => [p.type, p.value]));
  return {
    y: Number(parts.year),
    m: Number(parts.month),
    d: Number(parts.day),
    h: Number(parts.hour === '24' ? '0' : parts.hour),
    min: Number(parts.minute),
  };
}

export function isoShanghai(y: number, m: number, d: number, h = 10, min = 0): string {
  return `${y}-${pad2(m)}-${pad2(d)}T${pad2(h)}:${pad2(min)}:00+08:00`;
}

/** 把 Date 的 UTC 分量当作东八区墙上时间使用（用于纯日期运算） */
export function isoFromUtcMs(ms: number, h = 10, min = 0): string {
  const dt = new Date(ms);
  return isoShanghai(dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate(), h, min);
}

export function startOfTodayIso(): string {
  const p = shanghaiParts();
  return isoShanghai(p.y, p.m, p.d, 0, 0);
}

export function endOfTodayIso(): string {
  const p = shanghaiParts();
  return isoShanghai(p.y, p.m, p.d, 23, 59);
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  const p = shanghaiParts(d);
  return `${p.m}月${p.d}日 ${pad2(p.h)}:${pad2(p.min)}`;
}

export function todayDate(): string {
  const p = shanghaiParts();
  return `${p.y}-${pad2(p.m)}-${pad2(p.d)}`;
}
