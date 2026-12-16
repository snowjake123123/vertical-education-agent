import { z } from 'zod';
import { ToolError } from '../../../shared/errors';
import type { ToolContext, ToolDefinition } from '../types';
import { outcome, t } from '../types';
import { attendanceListCard, lessonBalanceCard, makeupListCard } from '../../cards/builders';
import { roundMoney } from '../helpers';
import { Params, scopeFragment } from '../../../shared/scope-sql';
import { query } from '../../../db/client';
import { formatDateTime } from '../../../shared/text';

const STATUS = z.enum(['present', 'leave', 'absent']);

const SELECT_ATTENDANCE = `
  select a.id, s.name as student_name, cg.name as class_name, co.name as course_name,
         to_char(a.class_date,'YYYY-MM-DD') as class_date, a.status, a.lesson_units, a.note, te.name as teacher_name
  from class_attendance a
  join student s on s.id = a.student_id
  join class_group cg on cg.id = a.class_group_id
  join course co on co.id = cg.course_id
  left join app_user te on te.id = a.teacher_id`;

async function scheduleForMark(ctx: ToolContext, scheduleId: string) {
  const rows = await ctx.tx.query<any>(
    `select s.id, s.org_id, s.campus_id, s.class_group_id, s.course_id, s.teacher_id, s.created_by,
            s.status, cg.name as class_name, cg.teacher_id as class_teacher_id, co.name as course_name
     from class_schedule s
     join class_group cg on cg.id = s.class_group_id
     join course co on co.id = s.course_id
     where s.org_id = $1 and s.id = $2 limit 1`,
    [ctx.auth.orgId, scheduleId],
  );
  return rows[0] ?? null;
}

const mark: ToolDefinition = {
  name: 'attendance.mark',
  description: '按课次点名：登记到场/请假/缺席，自动扣减课时并生成课消流水，请假自动生成待补课。用户说点名、考勤、签到、点到时使用。',
  input: z.object({
    scheduleId: z.string().uuid(),
    records: z
      .array(
        z.object({
          studentId: z.string().uuid(),
          status: STATUS,
          lessonUnits: z.number().min(0.5).max(4).optional(),
          note: z.string().max(100).optional(),
        }),
      )
      .min(1)
      .max(60),
    note: z.string().max(200).optional(),
  }),
  permission: 'attendance:create',
  resource: 'attendance',
  risk: 'high',
  allowedScopes: ['org', 'campus', 'class'],
  async prepare(args, auth) {
    const rows = await query<any>(
      `select cg.name as class_name, s.start_at, count(*)::int as roster
       from class_schedule s join class_group cg on cg.id=s.class_group_id
       left join student st on st.class_group_id=s.class_group_id and st.status='active'
       where s.org_id=$1 and s.id=$2 group by cg.name, s.start_at`,
      [auth.orgId, args.scheduleId],
    );
    const info = rows[0];
    const records = Array.isArray(args.records) ? args.records : [];
    const summary = info
      ? `为「${info.class_name}」${new Date(info.start_at).toLocaleString('zh-CN')} 点名 ${records.length} 人`
      : `为课次点名 ${records.length} 人`;
    return { summary, impact: '将写入考勤记录、扣减剩余课时并生成课消流水；请假会生成待补课。确认前不会落库。' };
  },
  async handler(ctx, args) {
    const schedule = await scheduleForMark(ctx, args.scheduleId);
    if (!schedule) throw new ToolError('VALIDATION_FAILED', '课次不存在');
    if (schedule.status === 'cancelled') throw new ToolError('CONFLICT', '这节课已取消，不能点名');
    if (ctx.auth.scope === 'campus' && !ctx.auth.campusIds.includes(schedule.campus_id)) {
      throw new ToolError('SCOPE_DENIED', '这节课不在你管辖的校区');
    }
    if (ctx.auth.scope === 'class' && schedule.class_teacher_id !== ctx.auth.userId && schedule.teacher_id !== ctx.auth.userId) {
      throw new ToolError('SCOPE_DENIED', '只能给本人任教的班级点名');
    }

    let consumed = 0;
    let makeupCreated = 0;
    let present = 0;
    let leave = 0;
    let absent = 0;

    for (const rec of args.records) {
      const students = await ctx.tx.query<{ id: string; name: string }>(
        `select id, name from student where org_id = $1 and id = $2 limit 1`,
        [ctx.auth.orgId, rec.studentId],
      );
      const student = students[0];
      if (!student) throw new ToolError('VALIDATION_FAILED', '学员不存在');
      const units = roundMoney(rec.lessonUnits ?? 1);

      const existing = await ctx.tx.query<{ id: string }>(
        `select id from class_attendance where class_schedule_id = $1 and student_id = $2 limit 1`,
        [schedule.id, rec.studentId],
      );
      if (existing[0]) {
        const old = await ctx.tx.query<{ student_course_id: string | null; lessons: string }>(
          `select student_course_id, lessons from lesson_consumption where attendance_id = $1`,
          [existing[0].id],
        );
        for (const row of old) {
          if (!row.student_course_id) continue;
          const back = Number(row.lessons);
          await ctx.tx.query(
            `update student_course set used_lessons = greatest(0, used_lessons - $2),
                    remaining_lessons = remaining_lessons + $2, status = 'active'
             where id = $1 and org_id = $3`,
            [row.student_course_id, back, ctx.auth.orgId],
          );
        }
        if (old.length) {
          await ctx.tx.query(`delete from lesson_consumption where attendance_id = $1`, [existing[0].id]);
        }
      }

      const saved = await ctx.tx.query<{ id: string }>(
        `insert into class_attendance (org_id, campus_id, class_group_id, class_schedule_id, student_id,
           teacher_id, class_date, status, lesson_units, note, created_by)
         values ($1,$2,$3,$4,$5,$6,current_date,$7,$8,$9,$10)
         on conflict (class_schedule_id, student_id) do update
           set status = excluded.status, lesson_units = excluded.lesson_units,
               note = excluded.note, created_by = excluded.created_by
         returning id`,
        [
          ctx.auth.orgId,
          schedule.campus_id,
          schedule.class_group_id,
          schedule.id,
          rec.studentId,
          schedule.teacher_id ?? ctx.auth.userId,
          rec.status,
          units,
          rec.note ?? null,
          ctx.auth.userId,
        ],
      );
      const attendanceId = saved[0].id;

      if (rec.status === 'present' || rec.status === 'absent') {
        const account = await ctx.tx.query<{ id: string; remaining_lessons: number }>(
          `select id, remaining_lessons from student_course
           where org_id = $1 and student_id = $2 and course_id = $3 and status = 'active'
           order by expires_at asc nulls last limit 1`,
          [ctx.auth.orgId, rec.studentId, schedule.course_id],
        );
        if (!account[0]) {
          throw new ToolError('VALIDATION_FAILED', `${student.name}还没有购买该课程的课时，无法扣课`);
        }
        if (Number(account[0].remaining_lessons) < units) {
          throw new ToolError(
            'VALIDATION_FAILED',
            `${student.name}剩余课时不足（剩余 ${account[0].remaining_lessons}，本次需扣 ${units}）`,
          );
        }
        await ctx.tx.query(
          `update student_course set used_lessons = used_lessons + $2,
                  remaining_lessons = remaining_lessons - $2,
                  status = case when remaining_lessons - $2 <= 0 then 'exhausted' else 'active' end
           where id = $1`,
          [account[0].id, units],
        );
        await ctx.tx.query(
          `insert into lesson_consumption (org_id, student_id, student_course_id, attendance_id, schedule_id,
             lessons, type, note, created_by)
           values ($1,$2,$3,$4,$5,$6,'normal',$7,$8)`,
          [
            ctx.auth.orgId,
            rec.studentId,
            account[0].id,
            attendanceId,
            schedule.id,
            units,
            rec.status === 'absent' ? '缺席扣课' : '到场扣课',
            ctx.auth.userId,
          ],
        );
        consumed += units;
        if (rec.status === 'present') present += 1;
        else absent += 1;
      } else {
        leave += 1;
        const existsMakeup = await ctx.tx.query<{ id: string }>(
          `select id from makeup_lesson where attendance_id = $1 and status in ('pending','scheduled') limit 1`,
          [attendanceId],
        );
        if (!existsMakeup[0]) {
          await ctx.tx.query(
            `insert into makeup_lesson (org_id, student_id, attendance_id, class_group_id, status, note, created_by)
             values ($1,$2,$3,$4,'pending',$5,$6)`,
            [ctx.auth.orgId, rec.studentId, attendanceId, schedule.class_group_id, '请假自动生成待补课', ctx.auth.userId],
          );
          makeupCreated += 1;
        }
      }
    }

    await ctx.tx.query(`update class_schedule set status = 'done' where id = $1 and org_id = $2`, [
      schedule.id,
      ctx.auth.orgId,
    ]);

    const rows = await ctx.tx.query<any>(`${SELECT_ATTENDANCE} where a.class_schedule_id = $1 order by s.name`, [
      schedule.id,
    ]);
    const text =
      `已完成${schedule.class_name}（${schedule.course_name}）点名：到场 ${present} 人、请假 ${leave} 人、缺席 ${absent} 人，` +
      `扣课 ${consumed} 课时${makeupCreated ? `，生成 ${makeupCreated} 条待补课` : ''}。`;
    return outcome(text, [attendanceListCard(rows, rows.length, `${schedule.class_name} · 点名结果`)], 'attendance', [
      t('class_attendance', rows.length, 'write'),
      t('lesson_consumption', consumed > 0 ? 1 : 0, 'write'),
      t('student_course', consumed > 0 ? 1 : 0, 'write'),
      t('makeup_lesson', makeupCreated, 'write'),
      t('class_schedule', 1, 'write'),
    ], {
      resourceId: schedule.id,
      after: {
        scheduleId: schedule.id,
        present,
        leave,
        absent,
        consumedLessons: consumed,
        makeupCreated,
        note: args.note ?? null,
      },
      result: { scheduleId: schedule.id, consumedLessons: consumed, makeupCreated },
    });
  },
};

const list: ToolDefinition = {
  name: 'attendance.list',
  description: '查询考勤记录。用户说考勤、点名记录、出勤情况、谁请假时使用。家长只能看自己孩子。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    scheduleId: z.string().uuid().optional(),
    classGroupId: z.string().uuid().optional(),
    status: STATUS.optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
  }),
  permission: 'attendance:read',
  resource: 'attendance',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [`a.org_id = ${p.add(ctx.auth.orgId)}`];
    if (ctx.auth.scope === 'campus') {
      where.push(`a.campus_id = any(${p.add(`{${ctx.auth.campusIds.join(',')}}`)}::uuid[])`);
    }
    if (ctx.auth.scope === 'class') {
      where.push(`cg.teacher_id = ${p.add(ctx.auth.userId)}`);
    }
    if (ctx.auth.scope === 'own') {
      const me = p.add(ctx.auth.userId);
      where.push(`(a.created_by = ${me} or a.teacher_id = ${me})`);
    }
    if (ctx.auth.scope === 'self') {
      where.push(`s.parent_user_id = ${p.add(ctx.auth.userId)}`);
    }
    if (args.studentId) where.push(`a.student_id = ${p.add(args.studentId)}`);
    if (args.scheduleId) where.push(`a.class_schedule_id = ${p.add(args.scheduleId)}`);
    if (args.classGroupId) where.push(`a.class_group_id = ${p.add(args.classGroupId)}`);
    if (args.status) where.push(`a.status = ${p.add(args.status)}`);
    if (args.dateFrom) where.push(`a.class_date >= ${p.add(args.dateFrom)}`);
    if (args.dateTo) where.push(`a.class_date <= ${p.add(args.dateTo)}`);
    if (!args.dateFrom) where.push(`a.class_date >= current_date - 30`);

    const rows = await ctx.tx.query<any>(
      `${SELECT_ATTENDANCE} where ${where.join(' and ')} order by a.class_date desc, s.name limit 100`,
      p.values,
    );
    if (!rows.length) {
      return outcome('没有符合条件的考勤记录。', [], 'attendance', [t('class_attendance', 0)], { after: { count: 0 } });
    }
    return outcome(
      `共 ${rows.length} 条考勤记录。`,
      [attendanceListCard(rows, rows.length)],
      'attendance',
      [t('class_attendance', rows.length)],
      { after: { count: rows.length } },
    );
  },
};

const balance: ToolDefinition = {
  name: 'lesson.balance',
  description: '查询学员课时余额与已用课时。用户说剩余课时、课消、还剩多少课、课时余额时使用。家长只能看自己孩子。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    keyword: z.string().max(30).optional(),
    courseId: z.string().uuid().optional(),
  }),
  permission: 'lesson:read',
  resource: 'lesson',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [scopeFragment('student', 's', ctx.auth, p)];
    if (args.studentId) where.push(`sc.student_id = ${p.add(args.studentId)}`);
    if (args.keyword) where.push(`s.name ilike ${p.add(`%${args.keyword}%`)}`);
    if (args.courseId) where.push(`sc.course_id = ${p.add(args.courseId)}`);
    const rows = await ctx.tx.query<any>(
      `select sc.id, s.name as student_name, co.name as course_name, cg.name as class_name,
              sc.total_lessons, sc.used_lessons, sc.remaining_lessons,
              to_char(sc.expires_at,'YYYY-MM-DD') as expires_at, sc.status
       from student_course sc
       join student s on s.id = sc.student_id
       join course co on co.id = sc.course_id
       left join class_group cg on cg.id = sc.class_group_id
       where ${where.join(' and ')} order by s.name, co.name limit 100`,
      p.values,
    );
    if (!rows.length) {
      return outcome('没有查到课时账户。', [], 'lesson', [t('student_course', 0)], { after: { count: 0 } });
    }
    const total = rows.reduce((n, r) => n + Number(r.remaining_lessons), 0);
    return outcome(
      `共 ${rows.length} 个课时账户，剩余 ${total} 课时。`,
      [lessonBalanceCard(rows)],
      'lesson',
      [t('student_course', rows.length), t('lesson_consumption', 0)],
      { after: { count: rows.length, remaining: total } },
    );
  },
};

const makeupCreate: ToolDefinition = {
  name: 'makeup.create',
  description: '为请假学员安排补课。用户说补课、安排补课、约补课时使用。',
  input: z.object({
    studentId: z.string().uuid(),
    scheduledAt: z.string().datetime({ offset: true }).optional(),
    note: z.string().max(200).optional(),
  }),
  permission: 'makeup:create',
  resource: 'makeup',
  risk: 'low',
  allowedScopes: ['org', 'campus', 'class'],
  async handler(ctx, args) {
    const p = new Params();
    const scope = scopeFragment('student', 's', ctx.auth, p);
    const students = await ctx.tx.query<{ id: string; name: string; class_group_id: string | null }>(
      `select s.id, s.name, s.class_group_id from student s where ${scope} and s.id = ${p.add(args.studentId)} limit 1`,
      p.values,
    );
    const student = students[0];
    if (!student) throw new ToolError('SCOPE_DENIED', '这个学员不在你的数据范围内');
    const pending = await ctx.tx.query<{ id: string }>(
      `select id from makeup_lesson where org_id = $1 and student_id = $2 and status = 'pending'
       order by created_at desc limit 1`,
      [ctx.auth.orgId, student.id],
    );
    if (pending[0]) {
      await ctx.tx.query(`update makeup_lesson set scheduled_at = $2, status = $3, note = coalesce($4, note) where id = $1`, [
        pending[0].id,
        args.scheduledAt ?? null,
        args.scheduledAt ? 'scheduled' : 'pending',
        args.note ?? null,
      ]);
    } else {
      await ctx.tx.query(
        `insert into makeup_lesson (org_id, student_id, class_group_id, status, scheduled_at, note, created_by)
         values ($1,$2,$3,$4,$5,$6,$7)`,
        [
          ctx.auth.orgId,
          student.id,
          student.class_group_id,
          args.scheduledAt ? 'scheduled' : 'pending',
          args.scheduledAt ?? null,
          args.note ?? null,
          ctx.auth.userId,
        ],
      );
    }
    const rows = await ctx.tx.query<any>(
      `select m.id, s.name as student_name, cg.name as class_name, m.status, m.scheduled_at, m.note
       from makeup_lesson m join student s on s.id = m.student_id
       left join class_group cg on cg.id = m.class_group_id
       where m.org_id = $1 and m.student_id = $2 order by m.created_at desc limit 20`,
      [ctx.auth.orgId, student.id],
    );
    return outcome(
      `已为${student.name}${args.scheduledAt ? `安排补课：${formatDateTime(args.scheduledAt)}` : '登记待补课'}。`,
      [makeupListCard(rows, `${student.name} · 补课安排`)],
      'makeup',
      [t('makeup_lesson', 1, 'write')],
      { resourceId: student.id, after: { studentId: student.id, scheduledAt: args.scheduledAt ?? null } },
    );
  },
};

const makeupList: ToolDefinition = {
  name: 'makeup.list',
  description: '查询补课安排。用户说补课记录、待补课、补课安排时使用。',
  input: z.object({
    studentId: z.string().uuid().optional(),
    status: z.enum(['pending', 'scheduled', 'done', 'cancelled']).optional(),
  }),
  permission: 'makeup:read',
  resource: 'makeup',
  risk: 'read',
  allowedScopes: ['org', 'campus', 'own', 'class', 'self'],
  async handler(ctx, args) {
    const p = new Params();
    const where = [`m.org_id = ${p.add(ctx.auth.orgId)}`];
    if (ctx.auth.scope === 'campus') where.push(`s.campus_id = any(${p.add(`{${ctx.auth.campusIds.join(',')}}`)}::uuid[])`);
    if (ctx.auth.scope === 'class') where.push(`cg.teacher_id = ${p.add(ctx.auth.userId)}`);
    if (ctx.auth.scope === 'own') where.push(`s.lead_id in (select l.id from lead l where l.owner_user_id = ${p.add(ctx.auth.userId)})`);
    if (ctx.auth.scope === 'self') where.push(`s.parent_user_id = ${p.add(ctx.auth.userId)}`);
    if (args.studentId) where.push(`m.student_id = ${p.add(args.studentId)}`);
    if (args.status) where.push(`m.status = ${p.add(args.status)}`);
    const rows = await ctx.tx.query<any>(
      `select m.id, s.name as student_name, cg.name as class_name, m.status, m.scheduled_at, m.note
       from makeup_lesson m join student s on s.id = m.student_id
       left join class_group cg on cg.id = m.class_group_id
       where ${where.join(' and ')} order by m.created_at desc limit 100`,
      p.values,
    );
    if (!rows.length) {
      return outcome('没有待处理的补课。', [], 'makeup', [t('makeup_lesson', 0)], { after: { count: 0 } });
    }
    return outcome(`共 ${rows.length} 条补课安排。`, [makeupListCard(rows)], 'makeup', [t('makeup_lesson', rows.length)], {
      after: { count: rows.length },
    });
  },
};

export const attendanceTools: ToolDefinition[] = [mark, list, balance, makeupCreate, makeupList];
