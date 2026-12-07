# 独立数据环境的后续应用发布

## 适用范围

服务器已完成首次独立数据蓝绿迁移。后续常规发布只更换应用，复用当前正式数据库、Redis 和业务文件目录；本流程不复制整库、不运行 Prisma 迁移、不重建数据库和 Redis。

部署工具为 `deploy/standalone/app-release.py`，复用已有镜像构建、容器排空和网关校验方法。首次独立数据迁移工具 `blue-green.py` 继续保留，但应用发布接管站点后禁止使用首次迁移操作覆盖它。

## 服务器核对结果（2026-12-01）

- 当前应用为 `sep-blue-backend`、`sep-blue-web`，均 healthy；后端容器实际镜像 ID 与历史 Compose 标签信息有差异，因此构建及回退以实际容器和镜像 ID 为准，不仅看旧配置文件。
- 当前正式数据库、Redis 是 `sep-bg-a0c00b2e7647-f1645356a10b-final-postgres`、`sep-bg-a0c00b2e7647-f1645356a10b-final-redis`。
- 文件使用该独立环境的 `final/files`，不退回 `/www/sep/uploads` 等首次迁移前的旧数据目录。
- `sep-test-*` 测试环境、`sep-ollama`、下载服务及算力平台不在操作范围内。

上述为本次只读核对结果；每次发布仍重新识别当前环境，不将本次数据库容器名称写死到部署逻辑里。

## Actions 操作

仓库 `12456756/SEP`，`main` 分支，`Deploy to Production`：

| action | release_tag | 行为 |
| --- | --- | --- |
| `app-stage` | 通常留空 | 等同一提交 Quality Gates 通过，构建、备份、排空旧应用、启动候选，等待验收 |
| `app-activate` | 填 stage 输出的标签 | 验证验收记录和健康状态，再切换公网 |
| `app-rollback` | 填需要撤回的当前或待验收版本标签 | 先停候选，再恢复其保留的上一版应用，继续使用当前数据 |
| `app-status` | 填候选标签 | 只显示标签、状态、应用容器名称及失败标记 |
| `schema-rehearse` | 通常留空 | 在独立临时 PostgreSQL 恢复备份，验证已审查的兼容迁移和旧客户端读取 |
| `schema-apply` | 填已验证的演练标签 | 要求相同 Prisma 内容与原数据库；短暂维护、停旧应用、备份后用 Prisma 正式迁移，再恢复旧应用 |

`app-stage` 成功后公网仍在维护页，需要完成验收并执行 `app-activate`。这不是全程无停机发布；镜像构建在维护前完成，维护覆盖排空、备份、启动及验收，避免两套后台 Worker 同时处理同一份数据。

镜像名为 `sep-app-backend:<tag>`、`sep-app-web:<tag>`、`sep-migrator:<tag>`；新发布容器名为 `sep-prod-<tag>-backend/web`，明确区分正式与测试服务。现有 `sep-app-<tag>-backend/web` 容器仍可识别、排空和回退。不覆盖旧应用容器，不自动清理镜像、数据或备份。

构建基础使用本次唯一的 `sep-app-base-backend/web/migrator:<tag>` 标签，指向检查过的实际镜像 ID；这些标签不会复制镜像内容，不覆盖旧标签。

## 发布顺序

1. 检查正式环境标记、四个现有服务健康状态、容器实际身份、网络、磁盘及数据库迁移记录。
2. 要求数据库所有成功迁移的名称、校验和与待发布代码完全一致。缺少迁移、未完成迁移、历史 SQL 变动或额外迁移都会在构建和维护前阻止发布。
3. 校验维护、候选和原始 Caddy 配置；继承现有上传限制和代理规则，替换全部 SEP 应用上游，其他站点原样保留。
4. 使用当前真实镜像作为构建基础，锁定构建产物的镜像 ID。新版 Web 构建时即指向配对后端，不能仍代理旧后端。
5. 保存私有应用配置，复用现有 bind mount、网络及应用内存/CPU 限额，不创建数据库服务。候选 Web 只绑定动态的本机端口。
6. 再次核对容器、活动标记、数据库及网关未在构建期间变化，再进入维护页。
7. 排空旧后端，发送 SIGTERM 并等待旧应用停止，不使用超时强杀；备份当前数据库和 Redis，并保存备份 SHA256。
8. 再次确认旧 Worker 停止，启动候选，检查后端 readiness、前端及前端代理的健康接口。
9. 验收后由独立 activate 操作切换公网；激活前再次核对候选归属、镜像、旧 Worker 状态及健康检查。

代码包上传超过 180 秒时，现有传输脚本仍会改为服务器主动下载相同提交的源码归档，并检查哈希。

## 私有验收与记录

服务器上查看候选端口：

```bash
docker port sep-app-<tag>-web 3000/tcp
```

根据返回的 `127.0.0.1:<port>` 建立 SSH 隧道即可验收，无需开放公网端口。登录和 Cookie 校验应使用匹配站点 Origin 的现有联调方式，不能凭首页可访问宣称客户端认证验收通过。

完成上传边界、错误回执、登录、运行配置等实际检查后，在 `/www/sep/app-releases/<tag>/acceptance.json` 记录：

```json
{
  "tag": "<tag>",
  "uploads": true,
  "client": true
}
```

只有真实验收通过后才能写入，不得提前填 true 绕过检查。上传验收无需提交收费生成任务。

发布状态、Compose、原 Caddy 配置、数据库/Redis 备份、哈希和操作日志均保存在 `/www/sep/app-releases/<tag>`，权限受限。Compose 和数据库备份含私有信息，不上传 Actions artifact、不提交 Git、不输出聊天。活动指针为 `.deploy/active-app-release`；待验收或需恢复状态由 `.deploy/app-release-pending` 标识。所有操作共用 `.deploy.lock`。

## 失败与回退

- 构建或预检查失败：旧应用继续服务。
- 进入维护后失败：尝试停止本次候选，再启动保留的上一版应用；等待 healthy 后恢复准入，确认 readiness 后恢复公网。
- 无法确认候选归属或候选停止失败：保留维护及状态，不并行启动两套 Worker，不强杀进程。
- 已发布新版本后，旧版本的回退操作被拒绝，避免撤销错误的版本。
- 回退只恢复程序，不恢复数据库、Redis 或业务文件；新版本期间的数据继续保留，不能声称回退会撤销外部扣费或配置更新。
- 如单独更新了视频 Profile 的参考图上限，回退旧应用前需核对其兼容性，必要时按保存的原配置恢复相应上限。这一数据更新不是 app-stage 自动执行的步骤。

## 当前 main 的数据库前置事项

图片 16 MiB 与超限提示改动没有数据库结构迁移，但当前 main 还包含 `58642d3c` 的企业折扣功能。

待执行迁移 `20261201011948_enterprise_employee_discount` 给三张表新增六个可空字段：

- `enterprises`：`employeeDiscountPercent`、`employeeDiscountStartsAt`、`employeeDiscountEndsAt`。
- `order_items`：`employeeDiscountPercent`、`originalAnnualPriceCNY`。
- `orders`：`employeePriceExpiresAt`。

服务器只读检查确认该迁移尚未执行，且无未完成迁移。因此当前完整 main 会被本流程在停服前拦住，不能直接启动新版。

发布前应另外在隔离数据库恢复备份、运行该 Prisma 迁移，核对旧数据与新增列，并验证旧应用对新增可空列的兼容性。通过后才能安排正式备份和迁移，再使用本流程发布应用。不得删除迁移文件、伪造迁移记录或跳过检查来放行。

该过程现由 `schema-release.py` 实现，只允许已审查的迁移名称与精确 SQL SHA256，不是允许任意待执行迁移。正式 apply 要求演练为 verified、Prisma 内容哈希一致、原数据库容器身份一致、兼容测试使用的旧后端镜像一致；再次执行已完成迁移为无写入操作。正式 apply 同样要求所选 main 提交的 Quality Gates 成功。

2026-12-01 已完成服务器演练，标签 `ac537cda666e-0d8d42328c9b`：从当时正式库在线备份恢复到独立 PostgreSQL，118 张原表的原始字段内容核对一致，迁移记录完整，新增六个可空字段存在，使用当时正式后端镜像的旧 Prisma Client 只读事务读取企业、订单、明细、用户、订阅成功。临时数据库已停止；演练数据、备份和审计保存在服务器 `/www/sep/schema-releases/<tag>` 私有目录，正式发布稳定后再处理清理。

## 验证边界

本次仅开发和测试发布工具，没有推送、触发 Actions、构建正式镜像、停止应用、修改正式数据库或切换网关。Linux 回归使用服务器临时目录中的源码副本，Shell 文件按 GitHub/Linux checkout 的 LF 换行验证，不把 Windows 工作区的 CRLF 当作生产归档格式。

- Windows 与 Linux 各自通过 52 项 Python 部署逻辑测试（原有 27 项、新增 25 项）。
- 本地 Quality Gates 提交校验及 Prisma 打包回归共 22 项通过。
- Linux Shell 语法、传输回退、原 standalone 和 production mock 部署回归通过；工作流 YAML 解析及新 action/质量检查配置核对通过。
- 根据服务器实际环境、挂载和网络生成的候选 Compose 通过 `docker compose config -q`，未执行 up/start。
- 服务器实际数据库的只读预检查确认当前 main 存在待执行迁移，并在任何构建、备份、维护或停服前正确拒绝。
- 原正式前后端容器 ID 未变，仍 healthy，正式 readiness 返回 HTTP 200。
- 尚未执行完整的正式镜像构建、真实候选切换或真实回退演练，不能据此宣称已经完成正式发布验收。
