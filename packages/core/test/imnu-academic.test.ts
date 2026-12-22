import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ACADEMIC_READY, createSuperJLU } from '../src/index.ts';
import { IMNU_ACADEMIC, parseImnuCompletion, parseImnuOfficialGpa, parseImnuPlan, parseImnuXhid } from '../src/jwxt/imnu-academic.ts';
import { renderCompletion } from '../src/jwxt/plan-view.ts';
import { displayedPlanStatus, rawPlanCourses } from '../src/jwxt/plan-matching.ts';
import type { CompletionData, PlanData } from '../src/jwxt/plan.ts';
import { blankSaved, normalizeSaved, STATE_KEY } from '../src/state.ts';
import { makeGrades } from '../src/grades/index.ts';
import { slotFrom } from '../src/timetable/index.ts';
import { ParseError } from '../src/internal.ts';
import type { HostBridge, HttpRequest, HttpResponse } from '../src/host.ts';

/** 基于真实内师大 `fasz=0` 抓包脱敏构造的学业进程快照 */
const SANITIZED_XYQK = {
  ret: 0,
  msg: '成功',
  data: {
    gpa: 3.56,
    gpazypm: '8/140',
    xwjd: '3.47',
    xwjdpm: '6/140',
    pjcj: 90.06,
    bjgms: '0',
    cxmcs: '0',
    hdzxf: 145.0,
    yxzxf: '145.00/165.00',
  },
};

const SANITIZED_XSKP = {
  ret: 0,
  msg: '成功',
  data: {
    xh: '20231100001',
    xm: '示例同学',
    sznj: '2023',
    skyx: '计算机科学技术学院',
    zymc: '计算机科学与技术',
    bjmc: '2023级计算机科学与技术师范1班',
  },
};

const SANITIZED_XYJC = {
  ret: 0,
  msg: '成功',
  data: [
    {
      nodeId: 'n-zybx',
      nodeName: '专业必修',
      leafNode: true,
      kcxz: '专业必修',
      yqzdxf: '43.0',
      hdxf: 43,
      children: [],
      kcList: [
        { kcbh: '2020008', kcmc: '线性代数', kkyx: '数学科学学院', xf: '3', rpxf: '3.00', kcxz: '专业必修', kclb: '', zhcj: '85', jd: '3.5', cjxnxq: '2023-2024-1', xdxnxq: '2023-2024-1', wczt: '已修' },
        { kcbh: '1919101', kcmc: '数据结构', kkyx: '计算机科学技术学院', xf: '4.00', rpxf: '4.00', kcxz: '专业必修', kclb: '理论课（含实践）', zhcj: '92', jd: '4', cjxnxq: '2024-2025-1', xdxnxq: '2024-2025-1', wczt: '已修，学分超出' },
      ],
    },
    {
      nodeId: 'n-ggwy',
      nodeName: '公共必修（外语）',
      leafNode: false,
      yqzdxf: '8.0',
      kcList: [],
      children: [
        {
          nodeId: 'n-ggyy',
          nodeName: '公共英语',
          parentId: 'n-ggwy',
          leafNode: true,
          kcxz: '公共英语',
          yqzdxf: '8',
          hdxf: 8,
          children: [],
          kcList: [
            { kcbh: '3090004', kcmc: '英语四级', kkyx: '外国语学院', xf: '2.00', rpxf: '2.00', kcxz: '公共英语', kclb: '理论课（不含实践）', zhcj: '94', cjxnxq: '2024-2025-2', xdxnxq: '2023-2024-1', wczt: '已修' },
          ],
        },
        {
          nodeId: 'n-ggry',
          nodeName: '公共日语',
          parentId: 'n-ggwy',
          leafNode: true,
          kcxz: '公共日语',
          yqzdxf: '8',
          hdxf: 0,
          children: [],
          kcList: [
            { kcbh: '3090014', kcmc: '日语四级', kkyx: '外国语学院', xf: '2.00', rpxf: '2.00', kcxz: '公共日语', kclb: '理论课（不含实践）', zhcj: '-', xdxnxq: '2023-2024-1', wczt: '未修' },
          ],
        },
      ],
    },
    {
      nodeId: 'n-tsxx',
      nodeName: '通识选修',
      leafNode: false,
      yqzdxf: '8.0',
      kcList: [],
      children: [
        {
          nodeId: 'n-tsrx',
          nodeName: '通识选修（任选）',
          parentId: 'n-tsxx',
          leafNode: true,
          kcxz: '通识选修',
          yqzdxf: '4',
          hdxf: 16,
          children: [],
          kcList: [
            { kcbh: '29ZG028', kcmc: '时间管理', kkyx: '教务处', xf: '1.00', kcxz: '通识选修', kclb: '理论课（不含实践）', zhcj: '100', cjxnxq: '2024-2025-2', wczt: '已修' },
          ],
        },
        {
          nodeId: 'n-tsbx',
          nodeName: '通识选修（必选）',
          parentId: 'n-tsxx',
          leafNode: true,
          kcxz: '通识选修',
          yqzdxf: '4',
          hdxf: 4,
          children: [],
          kcList: [
            { kcbh: '3500001', kcmc: '大学语文', kkyx: '文学院', xf: '2.000', rpxf: '2.00', kcxz: '通识必选', kclb: '理论课（含实践）', zhcj: '94', cjxnxq: '2023-2024-2', wczt: '课程替换' },
          ],
        },
      ],
    },
    {
      nodeId: 'n-zysj',
      nodeName: '专业实践',
      leafNode: true,
      kcxz: '专业实践',
      yqzdxf: '30.0',
      hdxf: 7,
      children: [],
      kcList: [
        { kcbh: '3419023', kcmc: '书写技能', kkyx: '计算机科学技术学院', xf: '1.00', rpxf: '1.00', kcxz: '专业实践', kclb: '理论课（不含实践）', xdxnxq: '2026-2027-1', wczt: '已选课，未录成绩' },
        { kcbh: '1919117', kcmc: '毕业论文（设计）', kkyx: '计算机科学技术学院', xf: '14.00', rpxf: '14.00', kcxz: '专业实践', kclb: '集中性实践环节', xdxnxq: '2026-2027-2', wczt: '已选课，未获得成绩' },
        { kcbh: '1919199', kcmc: '重修示例课', kkyx: '计算机科学技术学院', xf: '2.00', kcxz: '专业实践', xdxnxq: '2026-2027-1', wczt: '重修中，未获得成绩' },
        { kcbh: '1919198', kcmc: '未通过示例课', kkyx: '计算机科学技术学院', xf: '1.00', kcxz: '专业实践', zhcj: '52', cjxnxq: '2024-2025-2', wczt: '已修，未通过' },
        { kcbh: '1919197', kcmc: '空状态示例课', kkyx: '计算机科学技术学院', xf: '1.00', kcxz: '专业实践', wczt: '-' },
      ],
    },
    // fasz=0 下计划外课程为空壳时应跳过，避免与通识选修（任选）重复
    {
      nodeId: '0',
      nodeName: '计划外课程',
      leafNode: true,
      hdxf: 16,
      children: [],
      kcList: [],
    },
  ],
};

function makeJsonResponse(url: string, body: unknown): HttpResponse {
  return {
    status: 200,
    headers: [['content-type', 'application/json; charset=utf-8']],
    body: Buffer.from(JSON.stringify(body), 'utf8').toString('base64'),
    url,
  };
}

function makeMemoryHost(options: {
  initialStore?: Record<string, unknown>;
  onHttp?: (req: HttpRequest) => HttpResponse | Promise<HttpResponse>;
} = {}) {
  const store = new Map<string, unknown>(Object.entries(options.initialStore ?? {}));
  const prefs = new Map<string, unknown>();
  const requests: string[] = [];
  const host: HostBridge = {
    async info() {
      return {
        platform: 'macos',
        osVersion: '15.0',
        appVersion: '2.0.0',
        build: 'test',
        locale: 'zh-CN',
        colorScheme: 'light',
        reduceMotion: false,
        safeArea: { top: 0, right: 0, bottom: 0, left: 0 },
        capabilities: ['store-cas'],
        debug: true,
      };
    },
    http: {
      async request(req) {
        requests.push(req.url);
        if (options.onHttp) return options.onHttp(req);
        throw new Error('unexpected http call: ' + req.url);
      },
    },
    store: {
      async get(name) { return store.get(name) ?? null; },
      async set(name, value) { store.set(name, value); },
      async delete(name) { store.delete(name); },
      async list() { return [...store.keys()]; },
      async getVersioned(name) { return { value: store.get(name) ?? null, rev: '1' }; },
      async compareAndSet(name, _rev, value) {
        if (value === null) store.delete(name);
        else store.set(name, value);
        return '2';
      },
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
    on() { return () => {}; },
  };
  return { host, store, requests };
}

describe('IMNU academic progress (Phase 2)', () => {
  it('enables ACADEMIC_READY and exposes IMNU fasz=0 endpoints + xhid parser', () => {
    assert.equal(ACADEMIC_READY, true);
    assert.equal(IMNU_ACADEMIC.entry, '/admin/xsd/xskp?fasz=0');
    assert.match(IMNU_ACADEMIC.summary('ABC+1'), /\/admin\/xsd\/xskp\/xyqk\?fasz=0&xhid=ABC%2B1$/);
    assert.match(IMNU_ACADEMIC.tree('ABC'), /\/admin\/xsd\/xskp\/xyjc\?fasz=0&xhid=ABC&.*flag=1$/);
    assert.equal(parseImnuXhid('<input type="hidden" id="xhid" value="WGEyQ0123">'), 'WGEyQ0123');
    assert.equal(parseImnuXhid('<input value="WGEyQ9999" name="xhid">'), 'WGEyQ9999');
  });

  it('maps all official IMNU wczt status strings accurately', () => {
    assert.equal(displayedPlanStatus('已修'), '已修');
    assert.equal(displayedPlanStatus('已修，学分超出'), '已修');
    assert.equal(displayedPlanStatus('已修，学分未满'), '已修');
    assert.equal(displayedPlanStatus('课程替换'), '已修');
    assert.equal(displayedPlanStatus('已修，未通过'), '未通过');
    assert.equal(displayedPlanStatus('已选课，未录成绩'), '在修');
    assert.equal(displayedPlanStatus('已选课，未获得成绩'), '在修');
    assert.equal(displayedPlanStatus('重修中，未获得成绩'), '在修');
    assert.equal(displayedPlanStatus('未修'), '未修');
    assert.equal(displayedPlanStatus(''), undefined);
  });

  it('parses sanitized IMNU xyjc/xyqk/xskp snapshot with parent hdxf rollup and raw rendering', () => {
    const at = '2026-12-22T10:50:00';
    const meta = parseImnuCompletion(SANITIZED_XYQK, SANITIZED_XYJC, at, {
      cohort: 2023,
      major: '计算机科学与技术',
    });
    const plan = parseImnuPlan(SANITIZED_XYJC, at);

    assert.equal(meta.plan, '2023级 计算机科学与技术培养方案');
    assert.equal(meta.totalEarned, 145);
    assert.equal(meta.totalRequired, 165);

    const officialGpa = parseImnuOfficialGpa(SANITIZED_XYQK, at);
    assert.equal(officialGpa.source, 'official');
    assert.deepEqual(officialGpa.items, [
      { key: 'GPA', label: 'GPA', value: '3.56' },
      { key: 'GPAZYPM', label: 'GPA 专业排名', value: '8/140' },
      { key: 'XWJD', label: '学位绩点', value: '3.47' },
      { key: 'XWJDPM', label: '学位绩点排名', value: '6/140' },
    ]);
    assert.deepEqual(parseImnuOfficialGpa({ ret: 0, data: { gpa: 3.2, gpazypm: '-', xwjd: '' } }, at).items, [
      { key: 'GPA', label: 'GPA', value: '3.2' },
    ]);

    const view = renderCompletion(meta, plan, [], [], { mode: 'raw' });
    assert.ok(view);
    assert.deepEqual(
      view.groups[0]!.courses.map(c => [c.code, c.score ?? '', c.point ?? '']),
      [['2020008', '85', '3.5'], ['1919101', '92', '4']],
    );
    // 跳过空壳 nodeId="0"（计划外课程），保留 4 个一级课组
    assert.deepEqual(view.groups.map(g => g.name), ['专业必修', '公共必修（外语）', '通识选修', '专业实践']);

    // 非叶子节点自动按官方 calculateNodeProp 汇总子节点教务 hdxf
    const wy = view.groups.find(g => g.code === 'n-ggwy')!;
    assert.equal(wy.required, 8);
    assert.equal(wy.earned, 8);
    assert.deepEqual(wy.children.map(c => [c.name, c.earned, c.required]), [['公共英语', 8, 8], ['公共日语', 0, 8]]);

    const ts = view.groups.find(g => g.code === 'n-tsxx')!;
    assert.equal(ts.required, 8);
    assert.equal(ts.earned, 20);
    assert.deepEqual(ts.children.map(c => [c.name, c.earned, c.required]), [['通识选修（任选）', 16, 4], ['通识选修（必选）', 4, 4]]);

    // 专业实践内验证全部 wczt 状态映射与字段清洗（'-' → ''）
    const sj = view.groups.find(g => g.code === 'n-zysj')!;
    assert.equal(sj.earned, 7, 'raw 模式严格保留教务 hdxf，不被子课程学分覆盖');
    assert.deepEqual(
      sj.courses.map(c => [c.code, c.status, c.score ?? '', c.term ?? '']),
      [
        ['3419023', '在修', '', ''],
        ['1919117', '在修', '', ''],
        ['1919199', '在修', '', ''],
        ['1919198', '未通过', '52', '2024-2025-2'],
        ['1919197', '', '', ''],
      ],
    );

    // 若计划外课程实际有课程，则应保留
    const withOutOfPlan = {
      ...SANITIZED_XYJC,
      data: [
        ...SANITIZED_XYJC.data.slice(0, -1),
        {
          nodeId: '0',
          nodeName: '计划外课程',
          leafNode: true,
          hdxf: 2,
          children: [],
          kcList: [{ kcbh: 'EXT01', kcmc: '跨专业选修', xf: '2.00', wczt: '已修', zhcj: '90', cjxnxq: '2025-2026-1' }],
        },
      ],
    };
    const metaOut = parseImnuCompletion({ ret: 0, data: {} }, withOutOfPlan, at);
    assert.equal(metaOut.groups.some(g => g.code === '0'), true);
    // yxzxf 缺失时兜底汇总一级课组 required / earned：43+8+8+30=89，43+8+20+7+2=80
    assert.equal(metaOut.totalRequired, 89);
    assert.equal(metaOut.totalEarned, 80);

    // 异常响应抛出 ParseError
    assert.throws(() => parseImnuPlan({ ret: 1, msg: '无权限' }, at), ParseError);
    assert.throws(() => parseImnuPlan(null, at), ParseError);
  });

  it('renderCompletion raw mode preserves only raw school values without grade/schedule inference', () => {
    const meta: CompletionData = {
      plan: '计算机科学与技术（2024级）',
      totalRequired: 160,
      totalEarned: 20,
      fetchedAt: '2026-12-22T10:50:00',
      groups: [
        { code: 'ZYBX', name: '专业必修', parent: '', required: 60, earned: 10, inProgress: 0, nature: '专业必修' },
      ],
    };
    const plan: PlanData = {
      fetchedAt: '2026-12-22T10:50:00',
      nodes: [{ code: 'ZYBX', name: '专业必修', parent: '', required: 60, earned: 10, nature: '专业必修' }],
      courses: [
        {
          code: 'CS01', name: '程序设计基础', credit: 4, hours: '64', nature: '专业必修', category: '',
          term: '2024-2025-1', examType: '', dept: '', group: '专业必修', groupCode: 'ZYBX',
          substituteFrom: '', substituteTo: '', score: '95', statusRaw: '已修', selected: '',
        },
        {
          code: 'CS02', name: '数据结构', credit: 4, hours: '64', nature: '专业必修', category: '',
          term: '', examType: '', dept: '', group: '专业必修', groupCode: 'ZYBX',
          substituteFrom: '', substituteTo: '', score: '', statusRaw: '', selected: '1',
        },
      ],
    };
    const grades = makeGrades([{ term: '2025-2026-1', name: '数据结构', credit: 4, scoreText: '90', nature: '专业必修' }]);
    const slots = [
      slotFrom({ name: '数据结构', teacher: '张老师', place: '科技楼', weekday: 1, periods: [1, 2], weeks: [1], source: 'school' }),
      slotFrom({ name: '课表独有课程', teacher: '李老师', place: '行知楼', weekday: 2, periods: [3, 4], weeks: [1], source: 'school' }),
    ];

    assert.deepEqual(rawPlanCourses(plan.courses).map(c => c.status), ['已修', '']);
    const raw = renderCompletion(meta, plan, grades, slots);
    assert.ok(raw);
    assert.equal(raw.groups.length, 1);
    assert.equal(raw.groups[0]!.earned, 10);
    assert.deepEqual(raw.groups[0]!.courses.map(c => [c.code, c.status, c.score ?? '']), [['CS01', '已修', '95'], ['CS02', '', '']]);
  });

  it('clears legacy empty-shell completion, syncs real IMNU academic endpoints cleanly, and rejects recalculate', async () => {
    const legacy = blankSaved();
    legacy.account = { username: '20231100001', studentId: '20231100001' };
    legacy.completion = { plan: '', totalRequired: 0, totalEarned: 0, groups: [], fetchedAt: '2026-12-10T00:00:00' };
    legacy.plan = { courses: [], nodes: [], fetchedAt: '2026-12-10T00:00:00' };
    legacy.officialGpa = { source: 'grades_jw_point', items: [{ key: 'JW_WEIGHTED', label: '旧兜底', value: '3.500' }], fetchedAt: '2026-12-10T00:00:00' };
    legacy.sync.completion = { status: 'ok', at: '2026-12-10T00:00:00' };
    legacy.sync.plan = { status: 'ok', at: '2026-12-10T00:00:00' };
    legacy.sync.officialGpa = { status: 'ok', at: '2026-12-10T00:00:00' };

    const normalized = normalizeSaved(legacy, '2026-12-22T10:50:00');
    assert.equal(normalized.completion, null);
    assert.equal(normalized.plan, null);
    assert.equal(normalized.officialGpa, null);
    assert.deepEqual(normalized.sync.completion, { status: 'idle', at: null });
    assert.deepEqual(normalized.sync.plan, { status: 'idle', at: null });
    assert.deepEqual(normalized.sync.officialGpa, { status: 'idle', at: null });

    const { host, requests } = makeMemoryHost({
      initialStore: {
        [STATE_KEY]: { version: 2, active: legacy, inactive: [] },
      },
      onHttp(req) {
        if (req.url.includes('/admin/xsd/xskp?fasz=0')) {
          return {
            status: 200,
            headers: [['content-type', 'text/html; charset=utf-8']],
            body: Buffer.from('<input type="hidden" id="xhid" value="ENC-XHID-1">', 'utf8').toString('base64'),
            url: req.url,
          };
        }
        if (req.url.includes('/admin/xsd/xskp/xyqk')) return makeJsonResponse(req.url, SANITIZED_XYQK);
        if (req.url.includes('/admin/xsd/xskp/xyjc')) return makeJsonResponse(req.url, SANITIZED_XYJC);
        if (req.url.includes('/admin/xsd/xskp/xskp')) return makeJsonResponse(req.url, SANITIZED_XSKP);
        throw new Error('Unexpected URL: ' + req.url);
      },
    });

    const app = createSuperJLU(host, { now: () => new Date('2026-12-22T02:50:00Z') });
    await app.init();
    assert.equal(app.state.get().completion, null);

    const [cStatus, pStatus, gStatus] = await Promise.all([
      app.sync.module('completion'),
      app.sync.module('plan'),
      app.sync.module('officialGpa'),
    ]);
    assert.equal(cStatus.status, 'ok');
    assert.equal(pStatus.status, 'ok');
    assert.equal(gStatus.status, 'ok');
    assert.ok(requests.some(u => u.includes('/admin/xsd/xskp/xyjc?fasz=0&xhid=ENC-XHID-1')));

    const comp = app.state.get().completion;
    assert.ok(comp);
    assert.equal(comp.plan, '2023级 计算机科学与技术培养方案');
    assert.equal(comp.totalEarned, 145);
    assert.equal(comp.totalRequired, 165);
    assert.equal(app.state.get().officialGpa?.items.length, 4);
    assert.equal(app.state.get().officialGpa?.items[2]?.value, '3.47');
    assert.equal(app.state.get().account?.college, '计算机科学技术学院');
    assert.equal(app.state.get().account?.major, '计算机科学与技术');

    await assert.rejects(() => app.academic.recalculate(true), /本版本不支持教务重新计算/);
    await assert.rejects(() => app.academic.job('job-1'), /本版本不支持教务重新计算/);

    // 演示模式保持正常
    await app.demo.enter();
    const demoComp = app.state.get().completion;
    assert.ok(demoComp);
    assert.deepEqual(
      demoComp.groups.map(g => g.name),
      ['通识必修', '公共必修', '专业必修', '专业选修', '教师教育', '专业实践'],
    );
    await app.demo.exit();
    assert.equal(app.state.get().completion?.totalEarned, 145);
  });
});
