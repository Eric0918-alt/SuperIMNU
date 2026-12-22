// 内蒙古师范大学本地模拟器虚拟世界数据（全部虚构，仅用于离线开发与自动化测试）。
export interface Account {
  studentId: string;
  xhid: string;
  name: string;
  college: string;
  major: string;
  cohort: number;
  className: string;
  xqdm: string;
}

export interface ImnuScheduleRow {
  kcmc: string;
  tmc: string;
  croommc: string;
  xingqi: string;
  djc: string;
  zcstr: string;
  zc: string;
}

export interface ImnuGradeRow {
  id: string;
  xnxq: string;
  kcmc: string;
  xf: string;
  kcxz: string;
  kclx: string;
  zhcj: string;
  jd: string;
  hdxf: string;
}

export interface ImnuExamRow {
  id: string;
  kspcmc: string;
  xh: string;
  xm: string;
  kcmc: string;
  kssj: string;
  jsmc: string;
  zwh: string;
}

export interface ImnuNotice {
  id: string;
  column: string;
  title: string;
  date: string;
  body: string;
}

export interface World {
  term: string;
  termStart: string;
  weeks: number;
  accounts: Account[];
  schedule: ImnuScheduleRow[];
  grades: ImnuGradeRow[];
  exams: ImnuExamRow[];
  notices: ImnuNotice[];
  release: { tag: string; published: string; body: string };
}

export function buildWorld(_seed = 20261207): World {
  const accounts: Account[] = [
    {
      studentId: '20241102001',
      xhid: 'sim-xhid-20241102001',
      name: '张同学',
      college: '计算机科学技术学院',
      major: '计算机科学与技术',
      cohort: 2024,
      className: '2024级计科1班',
      xqdm: '2',
    },
  ];
  const schedule: ImnuScheduleRow[] = [
    { kcmc: '[CS101] 数据结构', tmc: '张老师', croommc: '盛乐校区 行知楼101', xingqi: '1', djc: '1', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
    { kcmc: '[CS101] 数据结构', tmc: '张老师', croommc: '盛乐校区 行知楼101', xingqi: '1', djc: '2', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
    { kcmc: '[CS202] 操作系统', tmc: '李老师', croommc: '盛乐校区 大数据楼203', xingqi: '3', djc: '3', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
    { kcmc: '[CS202] 操作系统', tmc: '李老师', croommc: '盛乐校区 大数据楼203', xingqi: '3', djc: '4', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
    { kcmc: '[CS305] 数据库系统', tmc: '王老师', croommc: '赛罕校区 田家炳教育书院204', xingqi: '4', djc: '1', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
    { kcmc: '[CS305] 数据库系统', tmc: '王老师', croommc: '赛罕校区 田家炳教育书院204', xingqi: '4', djc: '2', zcstr: '1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16', zc: '1-16' },
  ];
  const grades: ImnuGradeRow[] = [
    { id: 'g1', xnxq: '2025-2026-1', kcmc: '程序设计基础', xf: '4', kcxz: '3', kclx: '必修', zhcj: '95', jd: '4.5', hdxf: '4' },
    { id: 'g2', xnxq: '2025-2026-1', kcmc: '高等数学A（上）', xf: '5', kcxz: '1', kclx: '必修', zhcj: '91', jd: '4.1', hdxf: '5' },
    { id: 'g3', xnxq: '2025-2026-2', kcmc: '离散数学', xf: '3', kcxz: '3', kclx: '必修', zhcj: '88', jd: '3.8', hdxf: '3' },
  ];
  const exams: ImnuExamRow[] = [
    { id: 'e1', kspcmc: '期末考试', xh: '20241102001', xm: '张同学', kcmc: '数据结构', kssj: '2027-01-06 08:20-10:20', jsmc: '盛乐校区 行知楼101', zwh: '18' },
    { id: 'e2', kspcmc: '期末考试', xh: '20241102001', xm: '张同学', kcmc: '操作系统', kssj: '2027-01-08 14:00-16:00', jsmc: '盛乐校区 大数据楼203', zwh: '07' },
  ];
  const notices: ImnuNotice[] = [
    { id: '3014', column: 'tzgg', title: '计算机科学技术学院关于2026年秋季学期期末考试安排的通知', date: '2026-12-10', body: '<p>各位同学：期末考试安排详见教务系统。</p>' },
    { id: '3004', column: 'tzgg', title: '关于开展2026-2027学年奖学金评定工作的通知', date: '2026-12-01', body: '<p>请符合条件的同学按时提交申请材料。</p>' },
  ];
  return {
    term: '2026-2027-1',
    termStart: '2026-09-07',
    weeks: 20,
    accounts,
    schedule,
    grades,
    exams,
    notices,
    release: { tag: 'v1.2.0', published: '2026-12-20T00:00:00Z', body: 'SuperIMNU 本地模拟器测试版本。' },
  };
}
