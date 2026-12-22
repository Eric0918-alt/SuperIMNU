// 其他站点模拟器：GitHub Releases（更新检查）与内师大公开站点存活页。
import { html, json, redirect, type SimRequest, type SimResponse } from '../http.ts';
import type { SimState } from '../state.ts';

export class MiscSite {
  hosts = ['api.github.com', 'github.com', 'jwc.imnu.edu.cn', 'lib.imnu.edu.cn', 'www.imnu.edu.cn'];
  private st: SimState;
  constructor(st: SimState) {
    this.st = st;
  }

  handle(req: SimRequest): SimResponse | null {
    const rel = this.st.world.release;
    if (req.host === 'api.github.com') {
      const m = /^\/repos\/([^/]+)\/([^/]+)\/releases\/latest$/.exec(req.path);
      if (!m) return json({ message: 'Not Found' }, 404);
      return json({
        tag_name: rel.tag,
        name: rel.tag,
        draft: false,
        prerelease: false,
        published_at: rel.published,
        body: rel.body,
        html_url: `https://github.com/${m[1]}/${m[2]}/releases/tag/${rel.tag}`,
        assets: [
          {
            name: 'SuperIMNU-macOS-universal.dmg',
            size: 1_400_000,
            browser_download_url: `https://github.com/${m[1]}/${m[2]}/releases/download/${rel.tag}/SuperIMNU-macOS-universal.dmg`,
          },
        ],
      });
    }
    if (req.host === 'github.com') {
      const m = /^\/([^/]+)\/([^/]+)\/releases\/latest$/.exec(req.path);
      if (m) return redirect(`https://github.com/${m[1]}/${m[2]}/releases/tag/${rel.tag}`);
      if (/\/releases\/tag\//.test(req.path)) return html(`<html><body><h1>${rel.tag}</h1></body></html>`);
      return null;
    }
    if (req.host === 'jwc.imnu.edu.cn') return html('<!doctype html><html><head><meta charset="utf-8"><title>内蒙古师范大学教务处</title></head><body>教务处官网</body></html>');
    if (req.host === 'lib.imnu.edu.cn') return html('<!doctype html><html><head><meta charset="utf-8"><title>内蒙古师范大学图书馆</title></head><body>图书馆</body></html>');
    if (req.host === 'www.imnu.edu.cn') return html('<!doctype html><html><head><meta charset="utf-8"><title>内蒙古师范大学</title></head><body>内师大主页</body></html>');
    return null;
  }
}
