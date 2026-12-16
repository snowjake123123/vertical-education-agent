import { z } from 'zod';
import { QUICK_COMMANDS } from '@va/shared';
import type { ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { helpCard } from '../../cards/builders';
import { searchMembers } from '../../../modules/members/repository';

const search: ToolDefinition = {
  name: 'member.search',
  description: '检索机构成员（顾问/老师/校长），用于任务分派与槽位解析。',
  input: z.object({
    keyword: z.string().max(30).optional(),
    role: z.enum(['admin', 'principal', 'consultant', 'teacher', 'parent']).optional(),
  }),
  permission: 'member:read',
  resource: 'member',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const rows = await searchMembers(ctx.tx, ctx.auth.orgId, args);
    if (!rows.length) {
      return outcome('没有找到符合条件的成员。', [], 'member', [], { after: { count: 0 } });
    }
    const text =
      `共 ${rows.length} 位成员：` +
      rows.map((r) => `${r.name}（${r.role_name}${r.scope === 'campus' ? '·校区' : ''}）`).join('、') +
      '。';
    return outcome(text, [], 'member', [t('app_user', rows.length)], { after: { count: rows.length } });
  },
};

const help: ToolDefinition = {
  name: 'help.commands',
  description: '返回当前角色可用的能力清单与示例指令。用户问能做什么、帮助时使用。',
  input: z.object({}).strict(),
  permission: null,
  resource: 'help',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx) {
    const examples = QUICK_COMMANDS[ctx.auth.roleKey] ?? QUICK_COMMANDS.consultant;
    const groups = [
      { title: '招生与试听', examples: examples.slice(0, 3) },
      { title: '数据与任务', examples: examples.slice(3) },
      { title: '更多', examples: [{ label: '经营报表', text: '出一下本月招生报表' }, { label: '我的任务', text: '我今天有什么任务' }] },
    ];
    return outcome(
      `我是${ctx.auth.roleName}助手，可以帮你登记线索与试听、认领公海、记录跟进、查询画像、学员分班、新建课程与排课、填写点评、生成经营报表、分派与完成任务。`,
      [helpCard(groups)],
      'help',
      [],
      { after: { role: ctx.auth.roleKey } },
    );
  },
};

export const memberTools: ToolDefinition[] = [search, help];
