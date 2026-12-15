# 内蒙古师范大学学院历史通知栏（`notices`）

## 已收录来源（首批：计算机科学技术学院 `cs.imnu.edu.cn`）

全部基于博达站群（VSB）公开页面，**无需登录教务系统即可直连抓取**：

| 栏目 ID | 栏目名称 | 列表地址 | 博达栏目号 |
| --- | --- | --- | --- |
| `college:cs-tzgg` | 计算机科学技术学院·通知公告（默认） | `https://cs.imnu.edu.cn/tzgg.htm` | `1029` |
| `college:cs-xydt` | 计算机科学技术学院·学院动态 | `https://cs.imnu.edu.cn/xydt.htm` | `1011` |
| `college:cs-bksjy` | 计算机科学技术学院·本科生教育 | `https://cs.imnu.edu.cn/xspy/bksjy.htm` | `1025` |
| `college:cs-yjsjy` | 计算机科学技术学院·研究生教育 | `https://cs.imnu.edu.cn/xspy/yjsjy.htm` | `1026` |
| `college:cs-jxjy` | 计算机科学技术学院·继续教育 | `https://cs.imnu.edu.cn/xspy/jxjy.htm` | `1044` |
| `college:cs-kxyj` | 计算机科学技术学院·科学研究 | `https://cs.imnu.edu.cn/kxyj.htm` | `1053` |
| `college:cs-dtjs` | 计算机科学技术学院·党团建设 | `https://cs.imnu.edu.cn/dtjs.htm` | `1028` |
| `college:cs-ggzy` | 计算机科学技术学院·公共资源 | `https://cs.imnu.edu.cn/ggzy.htm` | `1030` |
| `college:cs-szml` | 计算机科学技术学院·师资名录 | `https://cs.imnu.edu.cn/szdw/szml.htm` | `1019` |
| `college:cs-szdw` | 计算机科学技术学院·师资队伍 | `https://cs.imnu.edu.cn/szdw/szdw.htm` | `1020` |

> 上游项目遗留的吉林大学校内 OA（`oa`）频道已停用移除；旧本地配置中的 `['oa']` 会在启动加载时自动迁移至 `['college:cs-tzgg']`。

## 三层数据融合与能力边界

1. **全量列表翻页**：刷新栏目时自动读取博达倒序分页（如 `xydt/19.htm` … `xydt/1.htm`）。
2. **本地永久归档**：缓存只增不删；某条通知在后续全量刷新时不再出现在官网列表页，会被标为「已下架」（`listed: false`）并继续保留在时间线中。
3. **手动限速历史回溯**：
   - 默认范围「全部历史」（也可选近 2 年 / 近 1 年），**严格限速每秒 2 次请求、单并发**，仅在用户手动触发时执行，不会后台静默扫描。
   - 兼容 `cs.imnu.edu.cn` 的分段编号规律：早期 `1000–1999` 步长 1，2025 年迁移后 `2004+` 步长 10（尾号 4），并以首页最新文章编号加缓冲作为上界，支持随时暂停与断点续扫。
   - **可选互联网档案馆补充**：勾选后经 `web.archive.org` CDX 接口查询历史列表快照与文章快照，尝试补回原站已彻底删除的页面；档案馆超时或不可用时静默降级，不影响主回溯结果。
   - **能力边界**：若原站已将文章彻底删除（404 或空壳页）且互联网档案馆亦未收录快照，则无法找回。
