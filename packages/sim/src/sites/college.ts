// 内师大计算机科学技术学院官网模拟器（cs.imnu.edu.cn，博达站群静态页面）。
import { html, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';

export class CollegeSite {
  hosts = ['cs.imnu.edu.cn'];
  private st: SimState;
  constructor(st: SimState) {
    this.st = st;
  }

  handle(req: SimRequest): SimResponse | null {
    const notices = this.st.world.notices;
    if (req.path === '/tzgg.htm' || req.path === '/') {
      const items = notices
        .map(n => `<li><a href="info/1029/${n.id}.htm">${n.title}</a><span>${n.date}</span></li>`)
        .join('');
      return html(`<!doctype html><html><head><meta charset="utf-8"><title>通知公告-计算机科学技术学院</title></head><body><ul class="list">${items}</ul></body></html>`);
    }
    const m = /^\/info\/\d+\/(\d+)\.htm$/.exec(req.path);
    if (m) {
      const n = notices.find(item => item.id === m[1]);
      if (!n) return html('<html><body>404</body></html>', 404);
      return html(`<!doctype html><html><head><meta charset="utf-8"><title>${n.title}</title></head><body><h1>${n.title}</h1><div class="v_news_content">${n.body}</div></body></html>`);
    }
    return null;
  }
}
