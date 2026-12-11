import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCourseName,
  parseImnuCalendarAndPeriods,
  parseImnuExamRows,
  parseImnuGradeRows,
  parseImnuScheduleHtmlParams,
  parseImnuScheduleRows,
} from '../src/jwxt/imnu.ts';
import { classifyImnuCometPoll } from '../src/auth/flow.ts';
import { createGradeRules, makeGrades } from '../src/grades/index.ts';

describe('IMNU jwxt adapter', () => {
  it('parses hidden xhid, xqdm, and studentName from schedule HTML', () => {
    const html = `
      <div>2026-2027学年第1学期张三的课表</div>
      <input type="hidden" id="xhid" value="WGEyQ0123456">
      <input type="hidden" id="xqdm" value="2">
    `;
    assert.deepEqual(parseImnuScheduleHtmlParams(html), { xhid: 'WGEyQ0123456', xqdm: '2', studentName: '张三' });
  });

  it('classifies auth.imnu.edu.cn comet QR poll responses accurately', () => {
    // Live unscanned ThinkPHP response must stay pending (NOT confirmed!)
    assert.equal(
      classifyImnuCometPoll({ code: 0, data: false, message: '操作失败', error: 'logic error' }),
      'pending',
    );
    assert.equal(classifyImnuCometPoll({ code: 'expired', data: false }), 'expired');
    assert.equal(classifyImnuCometPoll({ code: 0, data: false, message: '二维码已过期' }), 'expired');
    assert.equal(classifyImnuCometPoll({ code: 1, data: true, message: '操作成功' }), 'confirmed');
    assert.equal(classifyImnuCometPoll({ code: 1, data: { uid: '123' } }), 'confirmed');
  });

  it('parses calendar termStart, weeks, and unified periods', () => {
    const payload = {
      ret: 0,
      data: {
        zclist: [
          { zc: '1', minrq: '2026-08-31 00:00:00' },
          { zc: '2', minrq: '2026-09-07 00:00:00' },
        ],
        jcsjszList: [
          { jc: '1', kssj: '08:20', jssj: '09:10' },
          { jc: '2', kssj: '09:10', jssj: '10:00' },
          { jc: '5', kssj: '14:00', jssj: '14:50' },
        ],
      },
    };
    const { calendar, periods } = parseImnuCalendarAndPeriods(payload, '2026-2027-1');
    assert.equal(calendar.termStart, '2026-08-31');
    assert.equal(calendar.weeks, 2);
    assert.equal(calendar.termName, '2026-2027学年 第1学期');
    assert.deepEqual(periods, [
      { n: 1, start: '08:20', end: '09:10' },
      { n: 2, start: '09:10', end: '10:00' },
      { n: 5, start: '14:00', end: '14:50' },
    ]);
  });

  it('parses schedule rows stripping anchor tags and computing period range', () => {
    const payload = {
      ret: 0,
      data: [
        {
          id: 'row-1',
          kcmc: '<a href="javascript:void(0);">人工智能基础</a>',
          kcbh: '1919291',
          tmc: '<a href="javascript:void(0);">殷老师</a>',
          croommc: '<a href="javascript:void(0);">科技楼228</a>',
          xqmc: '盛乐校区',
          xingqi: 2,
          djc: 3,
          djs: 2,
          zcstr: '1,3,5,7',
          jxbid: 'jxb-1',
        },
      ],
    };
    const slots = parseImnuScheduleRows(payload);
    assert.equal(slots.length, 1);
    assert.equal(slots[0]!.name, '人工智能基础');
    assert.equal(slots[0]!.teacher, '殷老师');
    assert.equal(slots[0]!.place, '盛乐校区 科技楼228');
    assert.equal(slots[0]!.weekday, 2);
    assert.deepEqual(slots[0]!.periods, [3, 4]);
    assert.deepEqual(slots[0]!.weeks, [1, 3, 5, 7]);
  });

  it('parses grades with kcxz mapping and IMNU 0.5-step GPA fallback', () => {
    assert.equal(cleanCourseName('[1919110]计算机网络'), '计算机网络');
    const grades = parseImnuGradeRows([
      { xnxq: '2025-2026-1', kcmc: '[1919110]计算机网络', kcbh: '1919110', kcxz: '3', xf: '4.00', zhcj: '83', jd: 3.0, sfbk: '0' },
      { xnxq: '2025-2026-1', kcmc: '[29ZA034]意大利文化', kcbh: '29ZA034', kcxz: '6', xf: '1.00', zhcj: '100', jd: 4.5, sfbk: '0' },
    ]);
    assert.equal(grades[0]!.name, '计算机网络');
    assert.equal(grades[0]!.nature, '专业必修');
    assert.equal(grades[0]!.reportedPoint, 3.0);
    assert.equal(grades[1]!.nature, '通识选修');
    assert.equal(grades[1]!.reportedPoint, 4.5);

    const rules = createGradeRules();
    const imported = makeGrades([{ name: '离散数学', term: '2025-2026-1', credit: 3, scoreText: '88' }]);
    assert.equal(rules.pointOf(imported[0]!, 'reported'), 3.5);
  });

  it('parses exam rows cleanly', () => {
    const exams = parseImnuExamRows(
      {
        results: [
          {
            id: 'e1',
            kcmc: '[1919110]计算机网络',
            kssj: '2026-12-28 14:00-16:00',
            jsmc: '盛乐校区 行知楼222',
            zwh: '18',
            ksfs: '闭卷',
            xnxq: '2026-2027-1',
          },
        ],
      },
      '2026-2027-1',
      '2026-12-11T17:00:00',
    );
    assert.equal(exams.length, 1);
    assert.equal(exams[0]!.name, '计算机网络');
    assert.equal(exams[0]!.date, '2026-12-28');
    assert.equal(exams[0]!.start, '2026-12-28T14:00:00');
    assert.equal(exams[0]!.end, '2026-12-28T16:00:00');
    assert.equal(exams[0]!.seat, '18');
    assert.equal(exams[0]!.status, 'upcoming');
  });
});
