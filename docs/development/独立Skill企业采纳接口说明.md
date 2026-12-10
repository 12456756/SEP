# 独立 Skill 企业采纳与成员使用资格

本阶段在保存、本人提交之上增加企业采纳，不修改客户端，也不绑定数字员工。不包括撤销采纳、提交后的编辑、企业采纳新版、平台跨企业发布或实际执行。

## 业务流程

```mermaid
flowchart TD
  A[本人保存并上传] --> B[待提交：管理员可审阅，本人不可用]
  B --> C[本人提交指定版本]
  C --> D[待采纳：提交人本人可用]
  D --> E[企业管理员确认采纳]
  E --> F[已采纳：本企业成员可用]
```

- 采纳不会变更创建者、提交者、提交时间或原包，贡献者仍为原提交人。
- 只允许当前企业的企业管理员采纳本企业已提交的版本。平台管理员只能查看，普通成员不能采纳。
- 管理员审阅待提交包与成员获得使用资格是两种权限。审阅下载不代表已采纳。
- 本人记录接口继续仅返回本人记录；成员通过新增的 `available` 接口获取可用 Skill。
- 采纳后没有额外审批、授权分配表或按成员复制 Skill 包；每次请求根据有效企业成员身份和采纳版本判定权限。

## 数据与并发

在 `standalone_skills` 增加可空字段：`adoptedRevision`（Int）、`adoptedById`（String）、`adoptedByName`（String）、`adoptedAt`（DateTime）。尚未采纳时全部为 null。

`(id, adoptedRevision)` 通过复合外键指向该 Skill 自己的版本；`adoptedById` 指向用户，用户删除时置空，保留姓名快照和采纳记录。新增 `(enterpriseId, adoptedRevision)` 索引。无需新增采纳表，因为本阶段只支持原属企业采纳自己企业的 Skill。

采纳在短数据库事务内比较已提交版本，并通过旧采纳版本和时间条件更新。并发请求只有一个可以写入，其他请求返回首个成功结果，保留首次采纳人和时间。无需额外锁服务、消息队列或幂等键。请求中的 Skill ID 与版本已经标识同一次采纳。

迁移 `20261210120200_standalone_skill_enterprise_adoption` 由 Prisma 生成，只新增字段、索引和外键。原 Skill 不自动采纳，不清空数据。

## 企业采纳接口

`POST /api/enterprise/standalone-skills/{id}/adopt`

认证：`Authorization: Bearer <用户 accessToken>`。企业和操作者由登录身份查出，不由请求指定。浏览器继续沿用平台 CSRF 校验。

请求：

```json
{ "expectedRevision": 2 }
```

`expectedRevision` 是管理员看到的已提交版本，必须为正整数 JSON number。不增加备注、审批理由等必填项。

成功 HTTP 200（示例）：

```json
{
  "id": "skill_example",
  "enterpriseId": "enterprise_example",
  "enterpriseName": "示例企业",
  "ownerId": "user_example",
  "ownerName": "小李",
  "name": "销售表格整理",
  "description": "汇总销售 CSV",
  "status": "SUBMITTED",
  "currentRevision": 2,
  "submittedRevision": 2,
  "submittedById": "user_example",
  "submittedByName": "小李",
  "submittedAt": "2026-12-10T08:30:00.000Z",
  "adoptedRevision": 2,
  "adoptedById": "admin_example",
  "adoptedByName": "小王",
  "adoptedAt": "2026-12-10T09:00:00.000Z",
  "createdAt": "2026-12-10T08:00:00.000Z",
  "updatedAt": "2026-12-10T09:00:00.000Z",
  "revisions": [{
    "id": "revision_example",
    "revision": 2,
    "packageSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "packageFilename": "sales-skill.zip",
    "packageBytes": 2048,
    "packageFileCount": 3,
    "content": "# 销售表格整理\n汇总销售 CSV。",
    "createdAt": "2026-12-10T08:20:00.000Z"
  }],
  "replayed": false
}
```

重复采纳同一版本仍返回 HTTP 200，`replayed=true`。不会重新记录采纳时间和采纳人；采纳其他版本必须先满足已提交版本校验。

## 客户端可用接口

均使用用户 accessToken，与员工订阅令牌无关。

| Method / URL | 用途和返回 |
| --- | --- |
| `GET /api/client/standalone-skills/available?page=1&limit=20` | 本人已提交 + 企业已采纳的分页可用列表 |
| `GET /api/client/standalone-skills/available/{id}` | 读取一个可用 Skill，只包含授权版本正文和包元数据 |
| `GET /api/client/standalone-skills/available/{id}/artifact` | 下载授权版本 ZIP，保留脚本、资源，提供 `X-SHA256` |

列表可选 `q`、`status`、`adoption`；分页沿用已有规则。保存但未提交的记录不会出现在可用列表，同一条 Skill 不会因同时满足本人和企业资格而重复。

列表 HTTP 200 示例：

```json
{
  "items": [{
    "id": "skill_example",
    "enterpriseId": "enterprise_example",
    "enterpriseName": "示例企业",
    "ownerId": "user_example",
    "ownerName": "小李",
    "name": "销售表格整理",
    "description": "汇总销售 CSV",
    "status": "SUBMITTED",
    "currentRevision": 2,
    "submittedRevision": 2,
    "submittedById": "user_example",
    "submittedByName": "小李",
    "submittedAt": "2026-12-10T08:30:00.000Z",
    "adoptedRevision": 2,
    "adoptedById": "admin_example",
    "adoptedByName": "小王",
    "adoptedAt": "2026-12-10T09:00:00.000Z",
    "createdAt": "2026-12-10T08:00:00.000Z",
    "updatedAt": "2026-12-10T09:00:00.000Z",
    "revisions": [{
      "id": "revision_example",
      "revision": 2,
      "packageSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
      "packageFilename": "sales-skill.zip",
      "packageBytes": 2048,
      "packageFileCount": 3,
      "content": "# 销售表格整理\n汇总销售 CSV。",
      "createdAt": "2026-12-10T08:20:00.000Z"
    }],
    "canUse": true,
    "usableRevision": 2,
    "accessSource": "ENTERPRISE_ADOPTION"
  }],
  "total": 1,
  "page": 1,
  "limit": 20
}
```

详情返回列表中单个对象，不包裹 `items`。`accessSource=OWNER_SUBMISSION` 表示本人提交资格；`ENTERPRISE_ADOPTION` 表示企业采纳资格。版本从提交/采纳关联中读取，不取任意最新修订。

ZIP 下载成功不返回 JSON：`Content-Type: application/zip`，`Content-Disposition` 提供文件名，`X-SHA256` 提供摘要，`Cache-Control: private, no-store`。

## 管理页面与查询

原企业/平台管理列表和详情附带上述四个采纳字段。列表增加 `adoption=PENDING|ADOPTED`：`PENDING` 仅指已提交但未采纳，不包含未提交草稿；`ADOPTED` 为已采纳。原 `status` 筛选继续可用，两个条件同时满足才返回。

企业详情：待采纳时显示“采纳到企业”，确认框显示名称、版本和企业成员可用范围；提交期间禁用重复确认及取消。失败保留确认框及具体错误，成功更新详情并刷新列表。已采纳时显示采纳人、版本、时间及“本企业成员”使用范围。

平台详情只展示记录，不代企业采纳。待提交的 Skill 不提供采纳按钮。

## 异常

| HTTP | 场景 |
| --- | --- |
| 400 | 缺少版本、非正整数、非法查询条件；返回具体字段 `errors` |
| 401 | 凭据或会话无效，沿用认证模块错误 |
| 403 | 非企业成员、非企业管理员执行采纳，或浏览器来源校验失败 |
| 404 | Skill 不存在或跨企业；成员请求未获资格的内容/包；已获资格但原包缺失时保留文件服务具体消息 |
| 409 | 尚未提交：`STANDALONE_SKILL_NOT_SUBMITTED`；提交版本变化：`STANDALONE_SKILL_SUBMISSION_CHANGED`；并发状态变化：`STANDALONE_SKILL_ADOPTION_CHANGED` |
| 429 | 复用已有平台限流和 `Retry-After`，没有增加本模块队列或限流 |

版本变化 HTTP 409 示例：

```json
{
  "statusCode": 409,
  "message": "Skill 提交版本已变化，请刷新后再采纳",
  "code": "STANDALONE_SKILL_SUBMISSION_CHANGED",
  "details": { "expectedRevision": 1, "submittedRevision": 2 },
  "requestId": "request_example",
  "timestamp": "2026-12-10T09:00:00.000Z",
  "path": "/api/enterprise/standalone-skills/skill_example/adopt"
}
```

不把失败转为 HTTP 200，不在本模块新增“操作失败”的统一包装。文件服务异常继续传播；未知故障沿用平台现有日志和 500 处理，不把数据库内部细节直接暴露给客户端。

## 验证范围

- 单测：采纳条件、版本冲突、幂等回放、原包错误原样传播。
- 独立 PostgreSQL：8 请求并发采纳仅一次写入；保存、提交回归；成员资格切换；普通成员/跨企业拒绝；可用路由和 ZIP 下载；待采纳筛选不包含草稿。
- 前端：确认前不提交、成功反馈、具体错误保留、提交期间禁用、平台只读、筛选。
- 本地页面：企业/平台两种身份，电脑和手机布局、弹窗及下载完整性。

未接客户端执行链路，不能把通过下载验证等同于客户端已能执行 Skill。

本轮本地验证：18 项服务单测、10 项真实 PostgreSQL/HTTP 测试、8 项页面测试通过；前后端类型检查和后端构建通过。两位管理员交替发出 8 个并发采纳请求，只产生一次新采纳，所有回执保留首位成功操作者和时间。真实管理页面采纳后，普通成员通过认证接口下载 ZIP，已核验摘要及 SKILL.md、脚本、CSV 文件。企业端/平台端的 1440px 与 390px 页面、筛选和确认框已截图检查，没有页面整体横向溢出。未调用收费模型，未部署服务器。
