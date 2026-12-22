# @superimnu/sim — 内蒙古师范大学本地模拟器

零依赖 Node 本地模拟器，用于在不访问真实学校服务器的情况下调试与自动化测试 `SuperIMNU`：

- `auth.imnu.edu.cn`：微信扫码二维码申请、长轮询确认与 CAS 票据签发
- `jwxt.imnu.edu.cn`：当前学期、校历节次、周课表、历年成绩、考试安排与学籍信息
- `cs.imnu.edu.cn`：计算机科学技术学院通知列表与详情页
- `jwc.imnu.edu.cn` / `lib.imnu.edu.cn` / `www.imnu.edu.cn`：公开站点连通性检测
- `api.github.com` / `github.com`：`Eric0918-alt/SuperIMNU` 版本发布检查

## 启动方式

```sh
node packages/sim/src/cli.ts --rtt 10 --no-https
```

## 控制面接口

- `GET /__sim/info`：返回端口、模拟账号与数据规模
- `GET /__sim/stats`：请求计数与延迟统计
- `POST /__sim/confirm-qr?short_id=<id>`：确认指定二维码扫码成功
- `POST /__sim/expire`：清空当前教务会话
- `POST /__sim/reset?state=1`：重置模拟器状态
