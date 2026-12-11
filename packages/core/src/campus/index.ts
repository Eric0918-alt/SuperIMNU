import type { CampusLink, SuperJLU } from '../api.ts';
import { ParseError } from '../internal.ts';

const links: CampusLink[] = [
  { id: 'jwxt', name: '内师大教务系统', desc: '课表、成绩、考试、培养方案', url: 'https://jwxt.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'jwc', name: '教务处官网', desc: '教务通知、教学日历与规章制度', url: 'https://jwc.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'auth', name: '统一身份认证', desc: '校园门户账号与安全绑定', url: 'https://auth.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
  { id: 'lib', name: '图书馆', desc: '馆藏检索、借阅与数字资源', url: 'https://lib.imnu.edu.cn/', needsVpnOffCampus: false, sso: false },
];

export function checkedTicket(_location: string | undefined, _service: string): string | null {
  return null;
}

export function createCampusModule(): SuperJLU['campus'] {
  return {
    links: () => links.map(x => ({ ...x })),
    async jump(id) {
      const link = links.find(entry => entry.id === id);
      if (!link) throw new ParseError('campus.jump', '未知校园服务');
      return { url: link.url, viaVpn: false };
    },
  };
}
