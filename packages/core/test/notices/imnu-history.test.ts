import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createSuperJLU } from '../../src/index.ts';
import type { HostBridge } from '../../src/host.ts';
import { dateOf, extractSiteMaxArticleId, parseBodaArticleMeta, parseBodaPager, parseCollegeList } from '../../src/notices/college.ts';
import { buildCandidateIds, cutoffDateForRange, detectStride, parseCdxRows, rawWaybackUrl, scanBodaHistory } from '../../src/notices/history.ts';
import { CS_IMNU_STRIDES } from '../../src/notices/catalog.ts';
import { normalizeSaved, blankSaved } from '../../src/state.ts';

function htmlReply(url: string, html: string, status = 200) {
  return {
    status,
    headers: [['content-type', 'text/html; charset=utf-8']] as [string, string][],
    body: Buffer.from(html, 'utf8').toString('base64'),
    url,
  };
}

function makeHost(handler: (url: string) => { status: number; headers: [string, string][]; body: string; url: string }): HostBridge {
  const kv = new Map<string, { value: unknown; rev: number }>();
  const prefs = new Map<string, unknown>();
  return {
    async info() {
      return { platform: 'macos', appVersion: '1.0.0', build: '1', osVersion: '15.0', debug: false, capabilities: ['store-cas'] };
    },
    http: {
      async request(req) {
        return handler(req.url);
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
    on() { return () => {}; },
  };
}

describe('IMNU CS college notices parser & history backfill', () => {
  it('parses MM/DD/YYYY HH:MM:SS and YYYY-MM-DD dates accurately', () => {
    assert.equal(dateOf('07/01/2025 11:46:16'), '2025-07-01T11:46:16');
    assert.equal(dateOf('11/16/2026 09:05'), '2026-11-16T09:05:00');
    assert.equal(dateOf('2026-05-06'), '2026-05-06');
    assert.equal(dateOf('2026年4月16日'), '2026-04-16');
  });

  it('parses cs.imnu.edu.cn div+dateR list items and paginated relative links', () => {
    const html = `
      <div>
        <div class="dateR gray">07/01/2025 11:46:16</div>
        <a href="info/1029/2704.htm" target="_blank" class="nLink">计算机科学技术学院行政部门通讯录</a>
      </div>
      <div class="sep"></div>
      <div>
        <div class="dateR gray">11/16/2026 10:00:00</div>
        <a href="info/1029/5404.htm" target="_blank" class="nLink">关于开展2026年度研究生中期考核的通知</a>
      </div>
    `;
    const items = parseCollegeList(html, 'college:cs-tzgg', 'https://cs.imnu.edu.cn/tzgg.htm');
    assert.equal(items.length, 2);
    assert.equal(items[0]!.id, 'cs-tzgg:1029-2704');
    assert.equal(items[0]!.publishedAt, '2025-07-01T11:46:16');
    assert.equal(items[0]!.url, 'https://cs.imnu.edu.cn/info/1029/2704.htm');
    assert.equal(items[0]!.listed, true);
    assert.equal(items[0]!.origin, 'list');

    // Sub-column paginated page resolves ../info/ cleanly
    const subHtml = `
      <div>
        <div class="dateR gray">04/07/2026 15:05:31</div>
        <a href="../../info/1025/4294.htm" class="nLink">本科生实习风采纪实</a>
      </div>
    `;
    const subItems = parseCollegeList(subHtml, 'college:cs-bksjy', 'https://cs.imnu.edu.cn/xspy/bksjy/4.htm');
    assert.equal(subItems.length, 1);
    assert.equal(subItems[0]!.url, 'https://cs.imnu.edu.cn/info/1025/4294.htm');
  });

  it('parses Boda reverse-numbered pager for top-level and sub-columns', () => {
    const html = `
      <span>共63条</span>
      <span class="p_pages">
        <span class="p_no_d">1</span>
        <span class="p_no"><a href="bksjy/4.htm">2</a></span>
        <span class="p_no"><a href="bksjy/3.htm">3</a></span>
        <span class="p_last"><a href="bksjy/1.htm">尾页</a></span>
      </span>
    `;
    const pager = parseBodaPager(html, 'https://cs.imnu.edu.cn/xspy/bksjy.htm');
    assert.equal(pager.totalItems, 63);
    assert.deepEqual(pager.pageUrls, [
      'https://cs.imnu.edu.cn/xspy/bksjy/4.htm',
      'https://cs.imnu.edu.cn/xspy/bksjy/3.htm',
      'https://cs.imnu.edu.cn/xspy/bksjy/2.htm',
      'https://cs.imnu.edu.cn/xspy/bksjy/1.htm',
    ]);

    const topHtml = `<span>共298条</span><span class="p_pages"><a href="xydt/19.htm">2</a><a href="xydt/1.htm">尾页</a></span>`;
    const topPager = parseBodaPager(topHtml, 'https://cs.imnu.edu.cn/xydt.htm');
    assert.equal(topPager.totalItems, 298);
    assert.equal(topPager.pageUrls.length, 19);
    assert.equal(topPager.pageUrls[0], 'https://cs.imnu.edu.cn/xydt/19.htm');
    assert.equal(topPager.pageUrls[18], 'https://cs.imnu.edu.cn/xydt/1.htm');
  });

  it('extracts Boda article metadata and rejects empty shell / 404 pages', () => {
    const valid = `
      <html><head><title>计算机科学技术学院2026年度国家奖学金公示-计算机科学技术学院</title></head>
      <body>
        <h2>计算机科学技术学院2026年度国家奖学金公示</h2>
        <div>[日期：2026-10-12]</div>
        <div class="v_news_content"><p>现将评审结果公示如下。</p><img src="https://zq.imnu.edu.cn/_vsl/demo/img1"></div>
      </body></html>
    `;
    const meta = parseBodaArticleMeta(valid, 'https://cs.imnu.edu.cn/info/1029/5204.htm');
    assert.ok(meta);
    assert.equal(meta.title, '计算机科学技术学院2026年度国家奖学金公示');
    assert.equal(meta.publishedAt, '2026-10-12');
    assert.ok(meta.article.text.includes('评审结果公示'));
    assert.deepEqual(meta.article.images, ['https://zq.imnu.edu.cn/_vsl/demo/img1']);

    const emptyShell = `<html><head><title>计算机科学技术学院</title></head><body><div class="v_news_content"></div></body></html>`;
    assert.equal(parseBodaArticleMeta(emptyShell, 'https://cs.imnu.edu.cn/info/1029/4394.htm'), null);

    const notFound = `<html><head><title>404错误提示</title></head><body>页面不存在</body></html>`;
    assert.equal(parseBodaArticleMeta(notFound, 'https://cs.imnu.edu.cn/info/1029/9999.htm'), null);

    assert.equal(extractSiteMaxArticleId('<a href="info/1011/5644.htm"><a href="info/1029/5404.htm">'), 5644);
  });

  it('detects stride and builds descending segmented candidate IDs', () => {
    assert.deepEqual(detectStride([2124, 2704, 4324, 5334, 5404]), { step: 10, residue: 4 });
    assert.deepEqual(detectStride([2124, 2704, 4324, 5404]), { step: 10, residue: 4 });
    assert.deepEqual(detectStride([1701, 1702, 1705]), { step: 1, residue: 0 });

    const cands = buildCandidateIds(2084, 1919, CS_IMNU_STRIDES);
    assert.deepEqual(cands, [2084, 2074, 2064, 1920, 1919]);
    assert.equal(cutoffDateForRange('all', new Date('2026-12-15T00:00:00Z')), null);
    assert.equal(cutoffDateForRange('2y', new Date('2026-12-15T00:00:00Z')), '2024-12-15');
  });

  it('parses Wayback CDX rows and converts archive URLs to raw id_ form', () => {
    const raw = rawWaybackUrl('https://web.archive.org/web/20250526183819/https://cs.imnu.edu.cn/info/1029/3104.htm');
    assert.equal(raw, 'https://web.archive.org/web/20250526183819id_/https://cs.imnu.edu.cn/info/1029/3104.htm');
    const rows = parseCdxRows(JSON.stringify([
      ['timestamp', 'original'],
      ['20250526183819', 'https://cs.imnu.edu.cn/info/1029/3104.htm'],
      ['bad', 'not-a-url'],
    ]));
    assert.deepEqual(rows, [{ timestamp: '20250526183819', original: 'https://cs.imnu.edu.cn/info/1029/3104.htm' }]);
  });

  it('supports pause/resume and skips known IDs in scanBodaHistory', async () => {
    const probed: string[] = [];
    const foundTitles: string[] = [];
    const ac = new AbortController();
    const res1 = await scanBodaHistory({
      channel: 'college:cs-tzgg',
      channelName: '计算机科学技术学院·通知公告',
      origin: 'https://cs.imnu.edu.cn',
      columnId: 1029,
      candidates: [5404, 5394, 5384, 5374],
      startIndex: 0,
      knownIds: new Set([5404]),
      cutoffDate: null,
      ratePerSecond: 1000,
      signal: ac.signal,
      async fetchPage(url) {
        probed.push(url);
        if (url.endsWith('/5394.htm')) {
          ac.abort(); // pause right after discovering 5394
          return {
            status: 200,
            html: '<html><head><title>已下架公示A-计算机科学技术学院</title></head><body>[日期：2026-11-10]<div class="v_news_content"><p>内容A</p></div></body></html>',
          };
        }
        return { status: 404, html: '' };
      },
      onFound({ item }) { foundTitles.push(item.title); },
      onProgress() {},
    });
    assert.equal(res1.done, false);
    assert.equal(res1.cursor, 2); // skipped 5404 (idx 0) + probed 5394 (idx 1)
    assert.deepEqual(probed, ['https://cs.imnu.edu.cn/info/1029/5394.htm']);
    assert.deepEqual(foundTitles, ['已下架公示A']);

    // Resume from cursor 2
    const res2 = await scanBodaHistory({
      channel: 'college:cs-tzgg',
      channelName: '计算机科学技术学院·通知公告',
      origin: 'https://cs.imnu.edu.cn',
      columnId: 1029,
      candidates: [5404, 5394, 5384, 5374],
      startIndex: res1.cursor,
      knownIds: new Set([5404, 5394]),
      cutoffDate: null,
      ratePerSecond: 1000,
      async fetchPage(url) {
        probed.push(url);
        if (url.endsWith('/5374.htm')) {
          return {
            status: 200,
            html: '<html><head><title>已下架公示B-计算机科学技术学院</title></head><body>[日期：2026-11-01]<div class="v_news_content"><p>内容B</p></div></body></html>',
          };
        }
        return { status: 404, html: '' };
      },
      onFound({ item }) { foundTitles.push(item.title); },
      onProgress() {},
    });
    assert.equal(res2.done, true);
    assert.deepEqual(foundTitles, ['已下架公示A', '已下架公示B']);
  });

  it('migrates legacy oa preference to empty unselected state in normalizeSaved', () => {
    const legacy = blankSaved();
    legacy.prefs.noticeChannels = ['oa'];
    const migrated = normalizeSaved(legacy, '2026-12-15T10:00:00+08:00');
    assert.deepEqual(migrated.prefs.noticeChannels, []);
  });

  it('backfill refreshes live list first so live notices are never mislabeled as delisted, and markAllRead scopes to channel', async () => {
    const host = makeHost(url => {
      if (url === 'https://cs.imnu.edu.cn/tzgg.htm') {
        return htmlReply(url, `
          <div><div class="dateR gray">11/16/2026 09:00:00</div><a href="info/1029/2084.htm" class="nLink">当前在榜通知</a></div>
          <span>共1条</span>
        `);
      }
      if (url === 'https://cs.imnu.edu.cn/xydt.htm') {
        return htmlReply(url, `
          <div><div class="dateR gray">11/15/2026 09:00:00</div><a href="info/1011/2074.htm" class="nLink">学院动态文章</a></div>
          <span>共1条</span>
        `);
      }
      if (url === 'https://cs.imnu.edu.cn/') {
        return htmlReply(url, '<a href="info/1011/2084.htm">最新</a>');
      }
      if (url === 'https://cs.imnu.edu.cn/info/1029/2064.htm') {
        return htmlReply(url, '<html><head><title>已下架公示-计算机科学技术学院</title></head><body>[日期：2026-09-07]<div class="v_news_content"><p>推免公示正文</p></div></body></html>');
      }
      if (url === 'https://cs.imnu.edu.cn/info/1029/2084.htm') {
        return htmlReply(url, '<html><head><title>当前在榜通知-计算机科学技术学院</title></head><body>[日期：2026-11-16]<div class="v_news_content"><p>在榜正文</p></div></body></html>');
      }
      return htmlReply(url, '<html><head><title>404错误提示</title></head></html>', 404);
    });

    const app = createSuperJLU(host, { now: () => new Date('2026-12-15T10:00:00+08:00') });
    await app.init();

    // Direct backfill WITHOUT calling refresh() first!
    const prog = await app.notices.backfill!('college:cs-tzgg', {
      range: 'all',
      resume: false,
      includeWayback: false,
      ratePerSecond: 10_000,
    });
    assert.equal(prog.done, true);
    assert.equal(prog.liveCount, 1);
    assert.equal(prog.delistedCount, 1);

    const tzItems = app.state.get().notices.filter(n => n.source === 'college:cs-tzgg');
    assert.equal(tzItems.length, 2);
    assert.equal(tzItems.find(n => n.id === 'cs-tzgg:1029-2084')?.listed, true);
    assert.equal(tzItems.find(n => n.id === 'cs-tzgg:1029-2064')?.listed, false);

    // Fetch a second column separately via single-channel refresh
    await app.notices.refresh({ channel: 'college:cs-xydt' });
    assert.equal(app.state.get().notices.filter(n => n.source === 'college:cs-xydt').length, 1);

    // markAllRead scoped to cs-tzgg only leaves cs-xydt unread!
    app.notices.markAllRead!('college:cs-tzgg');
    await new Promise(r => setTimeout(r, 20));
    assert.equal(app.state.get().notices.filter(n => n.source === 'college:cs-tzgg').every(n => n.read), true);
    assert.equal(app.state.get().notices.filter(n => n.source === 'college:cs-xydt').every(n => !n.read), true);
  });

  it('end-to-end: preserves delisted notices across refresh, recovers hidden notices via backfill & Wayback', async () => {
    let listShowsOld = true;
    const host = makeHost(url => {
      if (url === 'https://cs.imnu.edu.cn/tzgg.htm') {
        const oldRow = listShowsOld
          ? '<div><div class="dateR gray">11/01/2026 09:00:00</div><a href="info/1029/2074.htm" class="nLink">即将下架的公示</a></div>'
          : '';
        return htmlReply(url, `
          ${oldRow}
          <div><div class="dateR gray">11/16/2026 09:00:00</div><a href="info/1029/2084.htm" class="nLink">当前在榜通知</a></div>
          <span>共${listShowsOld ? 2 : 1}条</span>
        `);
      }
      if (url === 'https://cs.imnu.edu.cn/') {
        return htmlReply(url, '<a href="info/1011/2084.htm">最新</a>');
      }
      if (url === 'https://cs.imnu.edu.cn/info/1029/2064.htm') {
        return htmlReply(url, '<html><head><title>列表里找不到的隐藏公示-计算机科学技术学院</title></head><body>[日期：2026-10-15]<div class="v_news_content"><p>隐藏公示正文</p></div></body></html>');
      }
      if (url.startsWith('https://web.archive.org/cdx/search/cdx?url=cs.imnu.edu.cn%2Finfo%2F1029%2F*')) {
        return htmlReply(url, JSON.stringify([
          ['timestamp', 'original'],
          ['20250401120000', 'https://cs.imnu.edu.cn/info/1029/1918.htm'],
        ]));
      }
      if (url.startsWith('https://web.archive.org/cdx/search/cdx?url=cs.imnu.edu.cn%2Ftzgg.htm')) {
        return htmlReply(url, JSON.stringify([['timestamp', 'original']]));
      }
      if (url === 'https://web.archive.org/web/20250401120000id_/https://cs.imnu.edu.cn/info/1029/1918.htm') {
        return htmlReply(url, '<html><head><title>已彻底删除但被存档的公示-计算机科学技术学院</title></head><body>[日期：2025-03-20]<div class="v_news_content"><p>来自互联网档案馆的正文</p></div></body></html>');
      }
      return htmlReply(url, '<html><head><title>404错误提示</title></head></html>', 404);
    });

    const app = createSuperJLU(host, { now: () => new Date('2026-12-15T10:00:00+08:00') });
    await app.init();

    // 1. Single-channel refresh: both 2074 and 2084 are listed (works without CAS login!)
    await app.notices.refresh({ channel: 'college:cs-tzgg' });
    assert.equal(app.state.get().notices.length, 2);
    assert.equal(app.state.get().notices.every(n => n.listed === true), true);

    // 2. Second refresh after 2074 is removed from live list: 2074 is preserved and marked listed=false!
    listShowsOld = false;
    await app.notices.refresh({ channel: 'college:cs-tzgg' });
    const afterDelist = app.state.get().notices;
    assert.equal(afterDelist.length, 2);
    const delisted = afterDelist.find(n => n.id === 'cs-tzgg:1029-2074');
    assert.equal(delisted?.listed, false);

    // 3. Backfill with Wayback enabled (high speed for test)
    const progress = await app.notices.backfill!('college:cs-tzgg', {
      range: 'all',
      resume: false,
      includeWayback: true,
      ratePerSecond: 10_000,
    });
    assert.equal(progress.done, true);
    assert.equal(progress.found, 1); // 2064 recovered via live ID probe
    assert.equal(progress.waybackFound, 1); // 1918 recovered via Wayback
    assert.equal(progress.waybackStatus, 'ok');
    assert.equal(progress.liveCount, 1);
    assert.equal(progress.delistedCount, 3);

    const all = app.state.get().notices;
    assert.equal(all.length, 4);
    const hidden = all.find(n => n.id === 'cs-tzgg:1029-2064');
    assert.equal(hidden?.listed, false);
    assert.equal(hidden?.origin, 'scan');

    const archived = all.find(n => n.id === 'cs-tzgg:1029-1918');
    assert.equal(archived?.origin, 'wayback');
    assert.ok(archived?.archiveUrl?.includes('web.archive.org'));

    const d = await app.notices.detail('cs-tzgg:1029-1918');
    assert.ok(d.text.includes('来自互联网档案馆的正文'));
  });
});
