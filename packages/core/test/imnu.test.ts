import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  cleanCourseName,
  parseImnuCalendarAndPeriods,
  parseImnuExamRows,
  parseImnuGradeRows,
  parseImnuScheduleHtmlParams,
  parseImnuScheduleRows,
  parseImnuStudentProfile,
} from '../src/jwxt/imnu.ts';
import { classifyImnuCometPoll } from '../src/auth/flow.ts';
import {
  builtinSchemes,
  computeGrades,
  createGradeRules,
  imnuCsDegreeRequirement,
  isImnuCsMajor,
  makeGrades,
} from '../src/grades/index.ts';
import { createSuperJLU } from '../src/app.ts';
import type { HostBridge, HttpRequest, HttpResponse } from '../src/host.ts';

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

  it('merges adjacent single-period rows and treats djs as big-block index rather than span', () => {
    const payload = {
      ret: 0,
      data: [
        // 周一 1-2 节（第 1 大节 djs=1）
        { id: 'r1', kcmc: '<a>移动平台应用开发实践</a>', kcbh: '1919295', tmc: '<a>昭耐</a>', croommc: '<a>大数据楼214机房</a>', xqmc: '盛乐校区', xingqi: 1, djc: 1, djs: 1, zcstr: '1,16', jxbid: 'jxb-m' },
        { id: 'r2', kcmc: '<a>移动平台应用开发实践</a>', kcbh: '1919295', tmc: '<a>昭耐</a>', croommc: '<a>大数据楼214机房</a>', xqmc: '盛乐校区', xingqi: 1, djc: 2, djs: 1, zcstr: '1,16', jxbid: 'jxb-m' },
        // 周四 3-4 节（第 2 大节 djs=2）不应展开为 [3,4]+[4,5]
        { id: 'r3', kcmc: '<a>软件综合课程设计</a>', kcbh: '1919301', tmc: '<a>张老师</a>', croommc: '<a>科技楼228</a>', xqmc: '盛乐校区', xingqi: 4, djc: 3, djs: 2, zcstr: '16', jxbid: 'jxb-s' },
        { id: 'r4', kcmc: '<a>软件综合课程设计</a>', kcbh: '1919301', tmc: '<a>张老师</a>', croommc: '<a>科技楼228</a>', xqmc: '盛乐校区', xingqi: 4, djc: 4, djs: 2, zcstr: '16', jxbid: 'jxb-s' },
        // 周五 7-8 节（第 4 大节 djs=4）不应展开为 [7,10]+[8,11]
        { id: 'r5', kcmc: '<a>人工智能基础</a>', kcbh: '1919291', tmc: '<a>殷老师</a>', croommc: '<a>科技楼228</a>', xqmc: '盛乐校区', xingqi: 5, djc: 7, djs: 4, zcstr: '1,3,5,7,16', jxbid: 'jxb-a' },
        { id: 'r6', kcmc: '<a>人工智能基础</a>', kcbh: '1919291', tmc: '<a>殷老师</a>', croommc: '<a>科技楼228</a>', xqmc: '盛乐校区', xingqi: 5, djc: 8, djs: 4, zcstr: '1,3,5,7,16', jxbid: 'jxb-a' },
        // 跨午休（4 节与 5 节）不合并
        { id: 'r7', kcmc: '<a>实验课</a>', kcbh: '1919999', tmc: '<a>李老师</a>', croommc: '<a>实验楼101</a>', xqmc: '盛乐校区', xingqi: 2, djc: 4, djs: 2, zcstr: '16', jxbid: 'jxb-lab' },
        { id: 'r8', kcmc: '<a>实验课</a>', kcbh: '1919999', tmc: '<a>李老师</a>', croommc: '<a>实验楼101</a>', xqmc: '盛乐校区', xingqi: 2, djc: 5, djs: 3, zcstr: '16', jxbid: 'jxb-lab' },
      ],
    };
    const slots = parseImnuScheduleRows(payload);
    assert.equal(slots.length, 5);
    assert.deepEqual(slots[0]!.periods, [1, 2]);
    assert.equal(slots[0]!.name, '移动平台应用开发实践');
    assert.equal(slots[0]!.place, '盛乐校区 大数据楼214机房');
    assert.deepEqual(slots[1]!.periods, [4, 4]);
    assert.deepEqual(slots[2]!.periods, [5, 5]);
    assert.deepEqual(slots[3]!.periods, [3, 4]);
    assert.equal(slots[3]!.name, '软件综合课程设计');
    assert.deepEqual(slots[4]!.periods, [7, 8]);
    assert.equal(slots[4]!.name, '人工智能基础');
    assert.equal(slots[4]!.teacher, '殷老师');
  });

  it('parses student profile (college, major, cohort) from HTML and JSON', () => {
    const html = `
      <table>
        <tr><th>院系名称</th><td>计算机科学技术学院</td><th>专业名称</th><td>计算机科学与技术（师范）</td></tr>
        <tr><th>所在年级</th><td>2024级</td><th>班级</th><td>24计科1班</td></tr>
      </table>
    `;
    assert.deepEqual(parseImnuStudentProfile(html), {
      college: '计算机科学技术学院',
      major: '计算机科学与技术（师范）',
      cohort: 2024,
      className: '24计科1班',
    });
    assert.deepEqual(parseImnuStudentProfile({ data: { yxmc: '计算机科学技术学院', zymc: '软件工程', sznj: '2023', bjmc: '23软工2班' } }), {
      college: '计算机科学技术学院',
      major: '软件工程',
      cohort: 2023,
      className: '23软工2班',
    });
  });

  it('matches IMNU CS majors (ignoring parenthetical suffixes) and computes 2022-2023 & 2024-2025 GPA rules accurately', () => {
    for (const m of ['计算机科学与技术', '计算机科学与技术（师范）', '网络工程', '软件工程(卓越)', '数据科学与大数据技术']) {
      assert.equal(isImnuCsMajor(m), true, `should match ${m}`);
    }
    assert.equal(isImnuCsMajor('数学与应用数学'), false);
    assert.equal(isImnuCsMajor(null), false);

    const rules = createGradeRules();
    assert.equal(rules.effective('auto', 2024, { major: '软件工程' }), 'imnu-cs');
    assert.equal(rules.effective('auto', 2023, { major: '计算机科学与技术（师范）' }), 'imnu-cs');
    assert.equal(rules.effective('auto', 2024, { major: '汉语言文学' }), 'reported');
    assert.equal(imnuCsDegreeRequirement(2022), 1.9);
    assert.equal(imnuCsDegreeRequirement(2023), 1.9);
    assert.equal(imnuCsDegreeRequirement(2024), 2.3);
    assert.equal(imnuCsDegreeRequirement(2026), 2.3);

    // 2022-2023 级：4.5 阶梯制 + 五级制 + 二级制优先读教务 jd
    const samples2023 = makeGrades([
      { term: '2023-2024-1', name: 'A', credit: 2, scoreText: '100' },
      { term: '2023-2024-1', name: 'B', credit: 2, scoreText: '95' },
      { term: '2023-2024-1', name: 'C', credit: 2, scoreText: '94' },
      { term: '2023-2024-1', name: 'D', credit: 2, scoreText: '90' },
      { term: '2023-2024-1', name: 'E', credit: 2, scoreText: '85' },
      { term: '2023-2024-1', name: 'F', credit: 2, scoreText: '80' },
      { term: '2023-2024-1', name: 'G', credit: 2, scoreText: '75' },
      { term: '2023-2024-1', name: 'H', credit: 2, scoreText: '70' },
      { term: '2023-2024-1', name: 'I', credit: 2, scoreText: '65' },
      { term: '2023-2024-1', name: 'J', credit: 2, scoreText: '60' },
      { term: '2023-2024-1', name: 'K', credit: 2, scoreText: '59' },
      { term: '2023-2024-1', name: 'L', credit: 2, scoreText: '优' },
      { term: '2023-2024-1', name: 'M', credit: 2, scoreText: '良' },
      { term: '2023-2024-1', name: 'N', credit: 2, scoreText: '中' },
      { term: '2023-2024-1', name: 'O', credit: 2, scoreText: '及格' },
      { term: '2023-2024-1', name: 'P', credit: 2, scoreText: '不及格' },
      { term: '2023-2024-1', name: 'Q', credit: 2, scoreText: '合格', reportedPoint: 2.5 },
      { term: '2023-2024-1', name: 'R', credit: 2, scoreText: '合格', reportedPoint: null },
    ]);
    assert.deepEqual(
      samples2023.map(g => rules.pointOf(g, 'imnu-cs', 2023)),
      [4.5, 4.5, 4.0, 4.0, 3.5, 3.0, 2.5, 2.0, 1.5, 1.0, 0, 4.5, 3.5, 2.5, 1.5, 0, 2.5, null],
    );

    // 2024-2025 级：5.0 线性制（60=1.0, +0.1/分）+ 五级制 + 二级制（合格=3.0, 不合格=0）
    const samples2024 = makeGrades([
      { term: '2024-2025-1', name: 'A', credit: 4, scoreText: '100', nature: '专业必修' },
      { term: '2024-2025-1', name: 'B', credit: 3, scoreText: '95', nature: '专业必修' },
      { term: '2024-2025-1', name: 'C', credit: 3, scoreText: '90', nature: '专业必修' },
      { term: '2024-2025-1', name: 'D', credit: 2, scoreText: '83', nature: '专业必修' },
      { term: '2024-2025-1', name: 'E', credit: 2, scoreText: '75', nature: '专业必修' },
      { term: '2024-2025-1', name: 'F', credit: 2, scoreText: '61', nature: '专业必修' },
      { term: '2024-2025-1', name: 'G', credit: 2, scoreText: '60', nature: '专业必修' },
      { term: '2024-2025-1', name: 'H', credit: 2, scoreText: '59', nature: '专业必修' },
      { term: '2024-2025-1', name: 'I', credit: 1, scoreText: '优', nature: '专业必修' },
      { term: '2024-2025-1', name: 'J', credit: 1, scoreText: '良', nature: '专业必修' },
      { term: '2024-2025-1', name: 'K', credit: 1, scoreText: '中', nature: '专业必修' },
      { term: '2024-2025-1', name: 'L', credit: 1, scoreText: '及格', nature: '专业必修' },
      { term: '2024-2025-1', name: 'M', credit: 1, scoreText: '不及格', nature: '专业必修' },
      { term: '2024-2025-1', name: 'N', credit: 2, scoreText: '合格', nature: '专业必修' },
      { term: '2024-2025-1', name: 'O', credit: 1, scoreText: '不合格', nature: '专业必修' },
    ]);
    assert.deepEqual(
      samples2024.map(g => rules.pointOf(g, 'imnu-cs', 2024)),
      [5.0, 4.5, 4.0, 3.3, 2.5, 1.1, 1.0, 0, 4.5, 3.5, 2.5, 1.5, 0, 3.0, 0],
    );
    // 二级制在 2024 级计入 GPA，不计入 pass-fail 排除列表
    const totals2024 = computeGrades(samples2024, builtinSchemes[0]!, 'imnu-cs', rules, 2024);
    assert.equal(totals2024.excluded.filter(e => e.reason === 'pass-fail').length, 0);
    assert.equal(totals2024.courses, samples2024.length);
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

  it('commits session end-to-end via createSuperJLU for concurrent qrPoll, webLogin, and sync.all', async () => {
    const kv = new Map<string, { value: unknown; rev: number }>();
    const prefs = new Map<string, unknown>();
    let cometCalls = 0;
    let casPostCalls = 0;
    let qrConfirmed = false;

    const jsonReply = (url: string, data: unknown, setCookies: string[] = []): HttpResponse => ({
      status: 200,
      headers: [
        ['content-type', 'application/json; charset=utf-8'],
        ...setCookies.map((c): [string, string] => ['set-cookie', c]),
      ],
      body: Buffer.from(JSON.stringify(data), 'utf8').toString('base64'),
      url,
    });

    const host: HostBridge = {
      async info() {
        return {
          platform: 'macos',
          osVersion: '15.0',
          appVersion: '1.0.0',
          build: '1',
          locale: 'zh-CN',
          colorScheme: 'light',
          reduceMotion: false,
          safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
          capabilities: ['store-cas', 'web-login', 'menu-bar'],
          debug: false,
        };
      },
      http: {
        async request(req: HttpRequest): Promise<HttpResponse> {
          if (req.url === 'https://jwxt.imnu.edu.cn/') {
            return {
              status: 302,
              headers: [
                ['location', 'https://auth.imnu.edu.cn/auth/cas/login?service=https%3A%2F%2Fjwxt.imnu.edu.cn%2Fadmin%2Fcaslogin'],
                ['set-cookie', 'uid=init-uid; Path=/; HttpOnly'],
              ],
              body: '',
              url: req.url,
            };
          }
          if (req.method === 'GET' && req.url.startsWith('https://auth.imnu.edu.cn/auth/cas/login')) {
            return {
              status: 200,
              headers: [
                ['content-type', 'text/html; charset=utf-8'],
                ['set-cookie', 'SID=sid-123; Path=/; HttpOnly'],
              ],
              body: Buffer.from('<html>统一身份认证中心</html>', 'utf8').toString('base64'),
              url: req.url,
            };
          }
          if (req.url.includes('/auth/base/get_url_qrcode')) {
            return jsonReply(req.url, {
              code: 1,
              data: { image_data: 'data:image/png;base64,iVBORw0KGgo=', short_id: 'short-abc' },
            });
          }
          if (req.url.includes('/auth/base/check_comet_login')) {
            cometCalls++;
            if (!qrConfirmed) {
              return jsonReply(req.url, { code: 0, data: false, message: '操作失败', error: 'logic error' });
            }
            await new Promise(r => setTimeout(r, 25));
            return jsonReply(req.url, { code: 1, data: true, message: '操作成功' });
          }
          if (req.method === 'POST' && req.url.startsWith('https://auth.imnu.edu.cn/auth/cas/login')) {
            casPostCalls++;
            const formStr = Buffer.from(req.body ?? '', 'base64').toString('utf8');
            assert.match(formStr, /fingerprint=[0-9a-f]{32}/);
            return {
              status: 302,
              headers: [['location', 'https://jwxt.imnu.edu.cn/admin/caslogin?ticket=ST-12345']],
              body: '',
              url: req.url,
            };
          }
          if (req.url.startsWith('https://jwxt.imnu.edu.cn/admin/caslogin?ticket=ST-12345')) {
            return {
              status: 302,
              headers: [
                ['location', 'https://jwxt.imnu.edu.cn/admin/?loginType=1'],
                ['set-cookie', 'jw_uf=uf-ok; Domain=.imnu.edu.cn; Path=/; HttpOnly'],
                ['set-cookie', 'JSESSIONID=jsess-ok; Path=/admin; HttpOnly'],
              ],
              body: '',
              url: req.url,
            };
          }
          if (req.url === 'https://jwxt.imnu.edu.cn/admin/?loginType=1') {
            return {
              status: 200,
              headers: [['content-type', 'text/html; charset=utf-8']],
              body: Buffer.from('<html>教务主页</html>', 'utf8').toString('base64'),
              url: req.url,
            };
          }
          if (req.url.includes('/admin/api/jcsj/xnxq/getCurrentXnxq')) {
            const cookieHeader = req.headers.find(([k]) => k.toLowerCase() === 'cookie')?.[1] ?? '';
            if (!cookieHeader.includes('jw_uf=uf-ok')) {
              return jsonReply(req.url, { ret: -1 });
            }
            return jsonReply(req.url, { ret: 0, data: { xnxqh: '2026-2027-1', currentUserName: '20231105999' } });
          }
          if (req.url.includes('/admin/api/getZclistByXnxq')) {
            return jsonReply(req.url, {
              ret: 0,
              data: {
                zclist: [{ zc: '1', minrq: '2026-08-31 00:00:00' }],
                jcsjszList: [{ jc: '1', kssj: '08:20', jssj: '09:10' }],
              },
            });
          }
          if (req.url.includes('/admin/xsd/pkgl/xskb/queryKbForXsd')) {
            return {
              status: 200,
              headers: [['content-type', 'text/html; charset=utf-8']],
              body: Buffer.from('<div>2026-2027学年第1学期测试同学的课表</div><input id="xhid" value="X1"><input id="xqdm" value="2">', 'utf8').toString('base64'),
              url: req.url,
            };
          }
          if (req.url.includes('/admin/xsd/pkgl/xskb/sdpkkbList')) {
            return jsonReply(req.url, { ret: 0, data: [] });
          }
          if (req.url.includes('/admin/xsd/xsdcjcx/xsdQueryXscjList')) {
            return jsonReply(req.url, {
              ret: 0,
              totalPages: 1,
              results: [
                { xnxq: '2024-2025-1', kcmc: '[1919110]数据结构', kcbh: '1919110', kcxz: '3', xf: '4.00', zhcj: '83', jd: 3.0, sfbk: '0' },
                { xnxq: '2024-2025-1', kcmc: '[1919112]程序设计实践', kcbh: '1919112', kcxz: '3', xf: '2.00', zhcj: '合格', jd: null, sfbk: '0' },
              ],
            });
          }
          if (req.url.includes('/admin/xsd/xsjbxx/xskp')) {
            return {
              status: 200,
              headers: [['content-type', 'text/html; charset=utf-8']],
              body: Buffer.from(
                '<table><tr><th>学院</th><td>计算机科学技术学院</td><th>专业</th><td>软件工程</td><th>所在年级</th><td>2024级</td></tr></table>',
                'utf8',
              ).toString('base64'),
              url: req.url,
            };
          }
          if (req.url.includes('/admin/xsd/kwglXsdKscx/ajaxXsksList')) {
            return jsonReply(req.url, { ret: 0, results: [] });
          }
          if (req.url.includes('/admin/xsd/xskp?fasz=')) {
            return {
              status: 200,
              headers: [['content-type', 'text/html; charset=utf-8']],
              body: Buffer.from('<input type="hidden" id="xhid" value="X1">', 'utf8').toString('base64'),
              url: req.url,
            };
          }
          if (req.url.includes('/admin/xsd/xskp/xskp')) {
            return jsonReply(req.url, {
              ret: 0,
              data: { sznj: '2024', skyx: '计算机科学技术学院', zymc: '软件工程', bjmc: '24软工1班' },
            });
          }
          if (req.url.includes('/admin/xsd/xskp/xyqk')) {
            return jsonReply(req.url, {
              ret: 0,
              data: { gpa: 3.2, gpazypm: '10/100', xwjd: '3.15', xwjdpm: '9/100', hdzxf: 6, yxzxf: '6.00/165.00' },
            });
          }
          if (req.url.includes('/admin/xsd/xskp/xyjc')) {
            return jsonReply(req.url, {
              ret: 0,
              data: [
                {
                  nodeId: 'g-zybx',
                  nodeName: '专业必修',
                  leafNode: true,
                  kcxz: '专业必修',
                  yqzdxf: '43.0',
                  hdxf: 6,
                  children: [],
                  kcList: [
                    { kcbh: '1919110', kcmc: '数据结构', xf: '4.00', kcxz: '专业必修', zhcj: '83', cjxnxq: '2024-2025-1', wczt: '已修' },
                    { kcbh: '1919112', kcmc: '程序设计实践', xf: '2.00', kcxz: '专业必修', zhcj: '合格', cjxnxq: '2024-2025-1', wczt: '已修' },
                  ],
                },
              ],
            });
          }
          if (req.url === 'https://cs.imnu.edu.cn/tzgg.htm') {
            return {
              status: 200,
              headers: [['content-type', 'text/html; charset=utf-8']],
              body: Buffer.from(
                '<div><div class="dateR gray">11/16/2026 09:00:00</div><a href="info/1029/5404.htm" class="nLink">关于开展2026年度研究生中期考核的通知</a></div><span>共1条</span>',
                'utf8',
              ).toString('base64'),
              url: req.url,
            };
          }
          throw new Error('Unexpected URL in test: ' + req.url);
        },
      },
      store: {
        async get(name) { return kv.get(name)?.value ?? null; },
        async set(name, value) { kv.set(name, { value, rev: (kv.get(name)?.rev ?? 0) + 1 }); },
        async delete(name) { kv.delete(name); },
        async list() { return [...kv.keys()]; },
        async getVersioned(name) { return kv.get(name) ?? { value: null, rev: 0 }; },
        async compareAndSet(name, expectedRev, value) {
          const cur = kv.get(name)?.rev ?? 0;
          if (cur !== expectedRev) return null;
          const next = cur + 1;
          kv.set(name, { value, rev: next });
          return next;
        },
        async clearAll() { kv.clear(); },
      },
      prefs: {
        async get(name) { return prefs.get(name) ?? null; },
        async set(name, value) { prefs.set(name, value); },
      },
      image: { async decodeGray() { return { width: 1, height: 1, pixels: '' }; } },
      open: { async url() {} },
      file: { async save() { return 'saved'; } },
      clipboard: { async write() {}, async clear() {} },
      notify: { async permission() { return 'granted'; }, async schedule() {}, async show() {} },
      widget: { async publish() {} },
      ui: { async setChrome() {}, async ready() {} },
      auth: {
        async webLogin() {
          return {
            finalUrl: 'https://jwxt.imnu.edu.cn/admin/',
            cookies: [
              {
                name: 'jw_uf',
                value: 'uf-ok',
                domain: '.imnu.edu.cn',
                path: '/',
                secure: true,
                httpOnly: true,
                expiresAt: Math.floor(Date.now() / 1000) + 3600,
              },
            ],
          };
        },
      },
      on() { return () => {}; },
    };

    const app = createSuperJLU(host);
    await app.init();

    const qr = await app.auth.qrStart!();
    assert.equal(qr.shortId, 'short-abc');
    assert.equal(await app.auth.qrPoll!(qr.shortId), 'pending');

    qrConfirmed = true;
    const [pollA, pollB] = await Promise.all([
      app.auth.qrPoll!(qr.shortId),
      app.auth.qrPoll!(qr.shortId),
    ]);
    assert.deepEqual(pollA, { step: 'success', username: '20231105999' });
    assert.deepEqual(pollB, { step: 'success', username: '20231105999' });
    assert.equal(cometCalls, 2); // 1 unscanned + 1 single-flight confirmed
    assert.equal(casPostCalls, 1);
    assert.equal(app.state.get().account?.studentId, '20231105999');
    assert.equal(app.state.get().session.jwxt, 'ok');

    const syncRes = await app.sync.all();
    for (const [mod, st] of Object.entries(syncRes)) {
      assert.notEqual(st.status, 'error', `module ${mod} should not fail: ${st.error?.message}`);
    }
    assert.equal(app.state.get().account?.name, '测试同学');
    assert.equal(app.state.get().account?.major, '软件工程');
    assert.equal(app.state.get().account?.cohort, 2024);
    assert.equal(app.state.get().prefs.cohort, 2024);
    assert.equal(app.grades.effectiveRule(), 'imnu-cs');
    const autoTotals = app.grades.compute({ scheme: 'comprehensive' });
    assert.equal(autoTotals.rule, 'imnu-cs');
    // (4 * 3.3 + 2 * 3.0) / 6 = 19.2 / 6 = 3.2
    assert.equal(autoTotals.gpa, 3.2);
    assert.equal(app.state.get().completion?.totalEarned, 6);
    assert.equal(app.state.get().completion?.totalRequired, 165);
    assert.equal(app.state.get().completion?.plan, '2024级 软件工程培养方案');
    assert.equal(app.state.get().completion?.groups[0]?.courses.length, 2);
    assert.deepEqual(
      app.state.get().officialGpa?.items.map(i => [i.label, i.value]),
      [['GPA', '3.2'], ['GPA 专业排名', '10/100'], ['学位绩点', '3.15'], ['学位绩点排名', '9/100']],
    );

    await app.auth.logout();
    assert.equal(app.state.get().account, null);

    const webRes = await app.auth.webLogin!();
    assert.deepEqual(webRes, { step: 'success', username: '20231105999' });
    assert.equal(app.state.get().account?.studentId, '20231105999');
    assert.equal(app.state.get().session.jwxt, 'ok');
  });
});
