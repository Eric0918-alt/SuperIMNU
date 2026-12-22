// 内师大统一身份认证模拟器（auth.imnu.edu.cn）：微信扫码二维码、长轮询确认与 CAS 票据签发。
import { cookie, html, json, redirect, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';

const PIXEL_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

export class AuthSite {
  hosts = ['auth.imnu.edu.cn'];
  private st: SimState;
  constructor(st: SimState) {
    this.st = st;
  }

  handle(req: SimRequest): SimResponse | null {
    if (req.path === '/auth/cas/login' || req.path === '/') {
      const ticket = req.query.get('sim_ticket');
      const service = req.query.get('service') || 'https://jwxt.imnu.edu.cn/';
      if (ticket && this.st.tickets.has(ticket)) {
        return redirect(`${service}${service.includes('?') ? '&' : '?'}ticket=${encodeURIComponent(ticket)}`);
      }
      return html('<!doctype html><html><head><meta charset="utf-8"><title>内蒙古师范大学统一身份认证</title></head><body><h1>统一身份认证</h1></body></html>', 200, [
        cookie('SID', this.st.id('sid-')),
      ]);
    }
    if (req.path === '/auth/base/get_url_qrcode') {
      const shortId = this.st.id('qr-');
      const acc = this.st.account();
      this.st.qr.set(shortId, { shortId, confirmed: false, expired: false, studentId: acc.studentId, created: Date.now() });
      return json({ code: 1, data: { short_id: shortId, image_data: PIXEL_PNG }, message: 'ok' });
    }
    if (req.path === '/index.php/auth/base/check_comet_login' || req.path === '/auth/base/check_comet_login') {
      const shortId = req.query.get('short_id') || req.form.get('short_id') || '';
      const q = this.st.qr.get(shortId);
      if (!q || q.expired) return json({ code: 'expired', data: 'expired', message: '二维码已过期' });
      if (!q.confirmed) return json({ code: 0, data: false, message: '操作失败', error: 'logic error' });
      const ticket = this.st.id('ST-imnu-');
      this.st.tickets.set(ticket, { studentId: q.studentId, used: false });
      return json({ code: 1, data: { redirect_url: `https://jwxt.imnu.edu.cn/?ticket=${encodeURIComponent(ticket)}` }, message: 'ok' });
    }
    return null;
  }
}
