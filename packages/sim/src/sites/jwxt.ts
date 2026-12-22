// 内师大本科教务系统模拟器（jwxt.imnu.edu.cn）：会话建会、当前学期、校历节次、课表、成绩、考试与空教室。
import { cookie, html, json, redirect, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';

export class JwxtSite {
  hosts = ['jwxt.imnu.edu.cn'];
  private st: SimState;
  constructor(st: SimState) {
    this.st = st;
  }

  private session(req: SimRequest) {
    const sid = req.cookies.JSESSIONID;
    return sid ? this.st.jwxt.get(sid) : undefined;
  }

  private requireAuth(req: SimRequest): SimResponse | null {
    if (this.session(req)) return null;
    return redirect('https://auth.imnu.edu.cn/auth/cas/login?service=' + encodeURIComponent('https://jwxt.imnu.edu.cn/'));
  }

  handle(req: SimRequest): SimResponse | null {
    if (req.path === '/' || req.path === '/admin/index') {
      const ticket = req.query.get('ticket');
      if (ticket) {
        const record = this.st.tickets.get(ticket);
        if (record && !record.used) {
          record.used = true;
          const sid = this.st.id('jwxt-');
          this.st.jwxt.set(sid, { id: sid, studentId: record.studentId, created: Date.now() });
          return redirect('https://jwxt.imnu.edu.cn/admin/index', 302, [cookie('JSESSIONID', sid)]);
        }
      }
      const unauth = this.requireAuth(req);
      if (unauth) return unauth;
      return html('<!doctype html><html><head><meta charset="utf-8"><title>内蒙古师范大学本科教务系统</title></head><body><h1>教务门户</h1></body></html>');
    }

    const unauth = this.requireAuth(req);
    if (unauth) return unauth;
    const sess = this.session(req)!;
    const acc = this.st.account(sess.studentId);
    const w = this.st.world;

    if (req.path === '/admin/api/jcsj/xnxq/getCurrentXnxq') {
      return json({ ret: 0, data: { xnxqh: w.term, currentUserName: acc.studentId } });
    }
    if (req.path === '/admin/api/getZclistByXnxq') {
      return json({
        ret: 0,
        data: {
          zclist: [{ zc: 1, rq: w.termStart }, { zc: w.weeks, rq: '2027-01-18' }],
          jcsj: [
            { jc: 1, kssj: '08:20', jssj: '09:05' },
            { jc: 2, kssj: '09:15', jssj: '10:00' },
            { jc: 3, kssj: '10:20', jssj: '11:05' },
            { jc: 4, kssj: '11:15', jssj: '12:00' },
            { jc: 5, kssj: '14:00', jssj: '14:45' },
            { jc: 6, kssj: '14:55', jssj: '15:40' },
            { jc: 7, kssj: '16:00', jssj: '16:45' },
            { jc: 8, kssj: '16:55', jssj: '17:40' },
            { jc: 9, kssj: '19:00', jssj: '19:45' },
            { jc: 10, kssj: '19:55', jssj: '20:40' },
          ],
        },
      });
    }
    if (req.path === '/admin/xsd/pkgl/xskb/queryKbForXsd') {
      return html(`<!doctype html><html><body><h2>${w.term}学年第1学期 ${acc.name}的课表</h2><input id="xhid" value="${acc.xhid}" /><input id="xqdm" value="${acc.xqdm}" /></body></html>`);
    }
    if (req.path === '/admin/xsd/pkgl/xskb/sdpkkbList') {
      return json({ ret: 0, data: w.schedule });
    }
    if (req.path === '/admin/xsd/xsdcjcx/xsdQueryXscjList') {
      return json({ ret: 0, totalPages: 1, results: w.grades });
    }
    if (req.path === '/admin/xsd/kwglXsdKscx/ajaxXsksList') {
      return json({ ret: 0, totalPages: 1, results: w.exams });
    }
    if (req.path === '/admin/xsd/xsjbxx/xskp' || req.path === '/admin/xsd/xsdcjcx/qbcjcx') {
      return html(`<table><tr><th>学号</th><td>${acc.studentId}</td></tr><tr><th>姓名</th><td>${acc.name}</td></tr><tr><th>学院</th><td>${acc.college}</td></tr><tr><th>专业</th><td>${acc.major}</td></tr><tr><th>入学年级</th><td>${acc.cohort}</td></tr><tr><th>班级</th><td>${acc.className}</td></tr></table>`);
    }
    return null;
  }
}
