import { describe, expect, it } from 'vitest';
import { Params, scopeFragment } from './scope-sql';
import type { AuthContext } from './permissions';

function auth(patch: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: 'u-1',
    name: '测试用户',
    orgId: 'o-1',
    roleKey: 'consultant',
    roleName: '招生顾问',
    scope: 'own',
    campusIds: ['c-1', 'c-2'],
    permissions: new Set<string>(),
    ...patch,
  };
}

describe('scopeFragment 数据作用域', () => {
  it('机构级只看 org_id', () => {
    const p = new Params();
    const sql = scopeFragment('lead', 'l', auth({ scope: 'org' }), p);
    expect(sql).toBe('l.org_id = $1');
    expect(p.values).toEqual(['o-1']);
  });

  it('校区级过滤 campus_id 数组', () => {
    const p = new Params();
    const sql = scopeFragment('lead', 'l', auth({ scope: 'campus' }), p);
    expect(sql).toContain('l.campus_id = any($2::uuid[])');
    expect(p.values).toEqual(['o-1', '{c-1,c-2}']);
  });

  it('顾问 own 范围只看本人负责线索', () => {
    const p = new Params();
    const sql = scopeFragment('lead', 'l', auth(), p);
    expect(sql).toBe('l.org_id = $1 and l.owner_user_id = $2');
    expect(p.values).toEqual(['o-1', 'u-1']);
  });

  it('own 范围下学员按线索归属过滤', () => {
    const p = new Params();
    const sql = scopeFragment('student', 's', auth(), p);
    expect(sql).toContain('s.lead_id in (select l2.id from lead l2 where l2.owner_user_id = $2)');
  });

  it('老师 class 范围按任教班级过滤学员', () => {
    const p = new Params();
    const sql = scopeFragment('student', 's', auth({ roleKey: 'teacher', scope: 'class' }), p);
    expect(sql).toContain('class_group cg where cg.teacher_id = $2');
    expect(p.values).toEqual(['o-1', 'u-1']);
  });

  it('家长 self 范围只看本人子女', () => {
    const p = new Params();
    const sql = scopeFragment('student', 's', auth({ roleKey: 'parent', scope: 'self' }), p);
    expect(sql).toContain('s.parent_user_id = $2');
  });

  it('不支持的作用域组合返回 false 且不残留参数', () => {
    for (const [resource, scope] of [
      ['lead', 'self'],
      ['lead', 'class'],
      ['task', 'self'],
    ] as const) {
      const p = new Params();
      expect(scopeFragment(resource, 'x', auth({ scope }), p)).toBe('false');
      expect(p.values).toEqual([]);
    }
  });
});
