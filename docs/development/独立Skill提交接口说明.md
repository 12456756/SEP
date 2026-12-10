# 独立 Skill：本人提交与使用资格

本文描述本人提交阶段。后续增加的企业采纳及成员可用接口见同目录《独立Skill企业采纳接口说明.md》；客户端、数字员工绑定、平台发布及实际执行仍未接入。

## 业务规则

- 保存上传后的状态为 `SAVED_NOT_SUBMITTED`，本人使用接口返回 `canUse=false`。
- 只有当前企业内的创建者可以提交自己的 Skill。企业管理员、平台管理员不能代别人提交。
- 提交时指定已看到的 `expectedRevision`，成功后记录版本、提交者、提交时间，状态变为 `SUBMITTED`。
- 同一 Skill、同一版本重复提交返回原结果，不改提交时间，不重复创建资格。
- 当前阶段不开放已提交记录的修改、撤回或二次提交。后续“修改后重新提交”应单独开发，不能覆盖原包。
- 管理员审阅下载与本人使用下载分开授权。管理员下载待提交包不代表获得使用资格。
- 管理列表默认返回两种状态，可通过 `status` 筛选；提交不会使记录从管理员列表消失。

## 认证

以下接口均要求 `Authorization: Bearer <用户 accessToken>`，不是员工订阅令牌。
用户和所属企业来自服务端身份查询，不接受请求指定提交人或企业。

## 提交

`POST /api/client/standalone-skills/{id}/submit`

```json
{ "expectedRevision": 2 }
```

成功 HTTP 200 示例（ID、摘要和时间仅为示例）：

```json
{
  "id": "skill_example",
  "enterpriseId": "enterprise_example",
  "enterpriseName": "示例企业",
  "ownerId": "user_example",
  "ownerName": "小李",
  "name": "销售表格整理",
  "description": "整理销售 CSV",
  "status": "SUBMITTED",
  "currentRevision": 2,
  "submittedRevision": 2,
  "submittedById": "user_example",
  "submittedByName": "小李",
  "submittedAt": "2026-12-10T08:30:00.000Z",
  "createdAt": "2026-12-10T08:00:00.000Z",
  "updatedAt": "2026-12-10T08:30:00.000Z",
  "revisions": [{
    "id": "revision_example",
    "revision": 2,
    "packageSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "packageFilename": "sales-skill.zip",
    "packageBytes": 2048,
    "packageFileCount": 3,
    "content": "# 销售表格整理\n读取 CSV 并汇总。",
    "createdAt": "2026-12-10T08:20:00.000Z"
  }],
  "canUse": true,
  "usableRevision": 2,
  "replayed": false
}
```

重试同一提交时仍为 HTTP 200，`replayed=true`，提交记录保持原值。无需额外提交幂等键：Skill ID 与版本已经唯一确定这次操作。

## 本人读取与下载

| 接口 | 成功结果 |
| --- | --- |
| `GET /api/client/standalone-skills?page=1&limit=20` | `{ items, total, page, limit }`，只含本人记录；每项带 `canUse`、`usableRevision` |
| `GET /api/client/standalone-skills/{id}` | 上述 Skill 对象，不包含提交操作专用的 `replayed` |
| `GET /api/client/standalone-skills/{id}/artifact` | HTTP 200 ZIP 文件，`X-SHA256` 为包摘要；完整包含原包脚本和资源 |

列表可选 `q`、`status`；`status` 为 `SAVED_NOT_SUBMITTED` 或 `SUBMITTED`。未提交记录返回 `canUse=false`、`usableRevision=null`，提交字段为 `null`。

本人使用下载只能读取已提交的指定版本，不能指定任意历史版本绕过提交。企业和平台现有审阅下载接口继续保留。

## 异常

| HTTP | 场景和信息 |
| --- | --- |
| 400 | 缺少版本、非正整数或查询参数错误；保留 `errors` 中字段和具体原因 |
| 401 | accessToken 或登录会话无效，沿用认证模块的具体错误 |
| 403 | 无有效企业身份；或未提交就请求本人使用下载（`STANDALONE_SKILL_NOT_SUBMITTED`） |
| 404 | Skill 不存在或不属于本人；下载时也可能是原包丢失，保留文件服务的具体消息 |
| 409 | 保存版本发生变化（`STANDALONE_SKILL_REVISION_CHANGED`），或重复提交指定了不同版本（`STANDALONE_SKILL_SUBMISSION_CHANGED`） |
| 429 | 复用现有平台频率限制，按实际 `Retry-After` 等待；本阶段未增加独立队列或新限流 |

409 示例（请求编号、时间和路径由现有 HTTP 过滤器补充）：

```json
{
  "statusCode": 409,
  "message": "Skill 版本已变化，请刷新后重试",
  "requestId": "request_example",
  "timestamp": "2026-12-10T08:30:00.000Z",
  "path": "/api/client/standalone-skills/skill_example/submit",
  "code": "STANDALONE_SKILL_REVISION_CHANGED",
  "details": { "expectedRevision": 1, "currentRevision": 2 }
}
```

本模块不把失败转为 HTTP 200，也不把不同异常合并成“提交失败”。未知程序或数据库故障仍按平台现有日志和 500 机制处理，不直接暴露数据库内部信息。

## 一致性与验证

提交在单个短事务内，通过 `status + currentRevision + ownerId + enterpriseId` 条件更新。保存也更新同一行，数据库行级竞争保证提交和保存只允许一方改变原版本；不在事务内上传文件或调用外部服务。

`submittedRevision` 通过复合外键指向该 Skill 自己的修订记录，避免挂到其他 Skill 的包。使用资格直接来自已提交状态和版本，不另存一份授权表。

迁移 `20261210120100_standalone_skill_submission` 只添加枚举值、可空字段和外键。既有保存记录保持待提交，不自动开放使用。

真实 PostgreSQL 并发及 HTTP 测试使用独立本地测试库：设置 `STANDALONE_SKILL_TEST_DATABASE_URL` 为 `127.0.0.1:5432/sep_standalone_skill_test` 后运行 `standalone-skill.postgres.spec.ts`。测试限制目标库并清理自己创建的记录。
