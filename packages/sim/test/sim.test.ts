import assert from 'node:assert/strict';
import test from 'node:test';
import { createSim } from '../src/server.ts';

test('IMNU simulator handles QR login, jwxt queries, college notices, and GitHub releases', async () => {
  const sim = await createSim({ httpsPort: null, rttMs: 0 });
  try {
    // 1. Start QR login
    const qrRes = await fetch(sim.prefixUrl('https://auth.imnu.edu.cn/auth/base/get_url_qrcode'), { method: 'POST' });
    assert.equal(qrRes.status, 200);
    const qr = await qrRes.json() as { code: number; data: { short_id: string; image_data: string } };
    assert.equal(qr.code, 1);
    assert.ok(qr.data.short_id);

    // Pending before confirm
    const pendingRes = await fetch(sim.prefixUrl(`https://auth.imnu.edu.cn/index.php/auth/base/check_comet_login?short_id=${encodeURIComponent(qr.data.short_id)}`));
    const pending = await pendingRes.json() as { data: unknown };
    assert.equal(pending.data, false);

    // Confirm via control endpoint
    const confirmRes = await fetch(`${sim.baseUrl}/__sim/confirm-qr?short_id=${encodeURIComponent(qr.data.short_id)}`, { method: 'POST' });
    assert.equal(confirmRes.status, 200);

    // Poll returns redirect_url with ticket
    const doneRes = await fetch(sim.prefixUrl(`https://auth.imnu.edu.cn/index.php/auth/base/check_comet_login?short_id=${encodeURIComponent(qr.data.short_id)}`));
    const done = await doneRes.json() as { code: number; data: { redirect_url: string } };
    assert.equal(done.code, 1);
    assert.match(done.data.redirect_url, /^https:\/\/jwxt\.imnu\.edu\.cn\/\?ticket=ST-imnu-/);

    // 2. Exchange ticket for jwxt JSESSIONID
    const loginRes = await fetch(sim.prefixUrl(done.data.redirect_url), { redirect: 'manual' });
    assert.equal(loginRes.status, 302);
    const setCookie = loginRes.headers.get('set-cookie') ?? '';
    const cookieHeader = setCookie.split(';')[0]!;
    assert.match(cookieHeader, /^JSESSIONID=jwxt-/);

    // 3. Query current term and grades
    const termRes = await fetch(sim.prefixUrl('https://jwxt.imnu.edu.cn/admin/api/jcsj/xnxq/getCurrentXnxq'), {
      headers: { cookie: cookieHeader },
    });
    const term = await termRes.json() as { ret: number; data: { xnxqh: string; currentUserName: string } };
    assert.equal(term.ret, 0);
    assert.equal(term.data.xnxqh, '2026-2027-1');
    assert.equal(term.data.currentUserName, '20241102001');

    const gradesRes = await fetch(sim.prefixUrl('https://jwxt.imnu.edu.cn/admin/xsd/xsdcjcx/xsdQueryXscjList'), {
      method: 'POST',
      headers: { cookie: cookieHeader },
    });
    const grades = await gradesRes.json() as { results: unknown[] };
    assert.equal(grades.results.length, 3);

    // 4. College notices
    const noticeRes = await fetch(sim.prefixUrl('https://cs.imnu.edu.cn/tzgg.htm'));
    assert.equal(noticeRes.status, 200);
    const noticeHtml = await noticeRes.text();
    assert.match(noticeHtml, /计算机科学技术学院/);

    // 5. GitHub Releases for Eric0918-alt/SuperIMNU
    const relRes = await fetch(sim.prefixUrl('https://api.github.com/repos/Eric0918-alt/SuperIMNU/releases/latest'));
    assert.equal(relRes.status, 200);
    const rel = await relRes.json() as { tag_name: string; html_url: string };
    assert.equal(rel.tag_name, 'v1.2.0');
    assert.equal(rel.html_url, 'https://github.com/Eric0918-alt/SuperIMNU/releases/tag/v1.2.0');
  } finally {
    await sim.close();
  }
});
