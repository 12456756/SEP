# 单张图片输入上限统一为 16 MiB

## 范围

下列入口以原始图片文件大小 16 MiB（16,777,216 字节）为上限：

- 客户端对话内嵌图片；Base64 编码后的体积另行计算，不能把编码长度直接限制为 16 MiB。
- 真实生图、图生图参考图片。
- 真实图生视频参考图片。
- 个人头像、企业 Logo，包含网页预检、上传拦截及服务端文件校验。

共享常量为 `backend/src/shared/image-input-limits.ts` 的 `IMAGE_INPUT_MAX_BYTES`。媒体参考常量、上传回执和缓存使用同一上限。

整次对话请求仍为 64 MiB。参考图合计大小、数量、格式、4096 像素宽高等规则继续独立生效。普通网页聊天附件的图片 10 MiB 限制、员工套餐封面和知识库文档限制不属于此次调整。

## 对话图片校验修复

移除对整段 Base64 使用嵌套重复正则的做法，避免大图触发 `Maximum call stack size exceeded`。

新流程：识别 MIME 和前缀；先检查编码长度、按末尾填充计算原始字节数；超限立即返回校验错误；在有界长度内逐个检查 Base64 字符及填充位置。不额外分配完整解码图片，也不修改客户端原始内容。

允许刚好 16 MiB 的原始内容。16 MiB 加 1 字节会被拒绝，即使两者的 Base64 编码字符串长度相同。通过 HTTP 校验管线验证：超限返回 HTTP 400、`INVALID_PARAMETER` 和具体字段、16 MiB 大小提示，不转交上游；原始字节流上传入口超限由 multipart 拦截返回 413。

HTTP/HTTPS 图片链接保留原有地址规则。本改动没有下载远程地址去测量图片文件大小，不能声称远程 URL 的图片也由 SEP 解码限到 16 MiB。

## 大小超限提示

对话内嵌图片超限继续返回 HTTP 400，字段错误及网关 `error.message` 明确包含 `单张图片不能超过 16 MiB（原始文件大小）`。

四个 multipart 图片上传入口超限返回 HTTP 413，不再只返回 `File too large`：

- 生图参考图片：`生图参考图片不能超过 16 MiB（单张原始文件大小）`。
- 图生视频参考图片：`图生视频参考图片不能超过 16 MiB（单张原始文件大小）`。
- 个人头像：`个人头像不能超过 16 MiB（单张原始文件大小）`。
- 企业 Logo：`企业 Logo不能超过 16 MiB（单张原始文件大小）`。

以生图参考上传为例，回执包含以下字段；`requestId`、时间和路径由现有异常处理器补齐：

```json
{
  "statusCode": 413,
  "message": "生图参考图片不能超过 16 MiB（单张原始文件大小）",
  "code": "FILE_TOO_LARGE",
  "field": "file",
  "maxBytes": 16777216,
  "error": {
    "message": "生图参考图片不能超过 16 MiB（单张原始文件大小）",
    "code": "FILE_TOO_LARGE",
    "source": "platform",
    "param": "file",
    "maxBytes": 16777216
  }
}
```

实际网关 `error` 还保留现有 `type`、`requestId` 字段。客户端应显示服务端的具体提示；此回执只说明大小超限，不代表格式、尺寸或 Profile 的其他校验已经通过。恰好 16 MiB 的文件通过大小拦截后，仍须继续业务校验。

图片上传拦截转换仅用于上述四个入口的本地文件大小拦截，不转换上游错误，不覆盖后续业务错误。运行配置另有较小上限时，客户端仍须按配置校验。

### 参考视频超限提示

参考视频文件的大小上限保持由 Profile 的 `maxVideoReferenceBytes` 配置，最高 90 MiB，本次只完善错误提示。流式字节计量和 Multer 单文件大小拦截均返回 HTTP 413、`VIDEO_REFERENCE_TOO_LARGE`，消息读取实际配置：

- 配置 90 MiB：`单个参考视频不能超过 90 MiB（94371840 字节）`。
- 配置 50 MiB：`单个参考视频不能超过 50 MiB（52428800 字节）`。
- 整个 multipart 请求超过 92 MiB：`参考视频上传请求总大小不能超过 92 MiB（96468992 字节）`，包含声明长度预检和无 Content-Length 的流式拦截。

回执顶层和 `error` 均包含 `message`、`code`、`maxBytes`、`limitScope`；`limitScope=file` 表示单文件超限，`limitScope=request` 表示整个上传请求超限。文件超限的 `error.param` 为 `file`。刚好达到单文件上限可继续格式及内容检查，超限在本地被拒绝，不上传算力平台。

## 既有视频 Profile 配置

正式 Profile 的 `capabilities.maxInputBytes` 是数据库配置。只更新代码的 16 MiB 上限，旧的 10 MiB Profile 仍会下发 10 MiB 并继续限制输入。

提供 `backend/prisma/raise-video-image-input-limit.ts` 更新旧默认值：

- 只选择 `kind=video` 且 `maxInputBytes` 恰为旧默认 10 MiB 的配置。
- 保留参考数量、时长、模型 ID、授权、验证状态等其他字段。
- 将 `maxInputBytes` 改为 16 MiB，并生成新的 `configVersion`，让客户端识别配置已更新。
- 显式配置了其他大小的 Profile 不自动覆盖；可通过后台保存配置调整。
- 默认只预览，只有加 `--apply` 才写入；事务内检查版本和原能力数据，冲突时回滚；重复执行不重复修改。

在确认使用目标环境的数据库连接后，从 backend 目录执行预览：

```powershell
pnpm exec tsx prisma/raise-video-image-input-limit.ts
```

发布新版代码后，使用同一个目标数据库执行：

```powershell
pnpm exec tsx prisma/raise-video-image-input-limit.ts --apply
```

然后重新预览，应无待更新的旧默认配置。客户端需主动重新获取 runtime，取得新的配置版本和上限；现有任务不应因本次调整被重新生成。

## 客户端对接

本次修改位于 SEP 仓库，未改动独立客户端仓库。核对本地 `D:/github/sep-client` 源码，仍有以下客户端自身的旧限制，需要客户端同步适配后才能完整使用新上限：

- `electron/common/platform/platform-api.ts` 的 `validateImageInput`：头像/Logo 仍限制 2 MiB。
- `electron/common/platform/sep-media-gateway-contract.ts`：图片参考回执的 `byteLength` 仍限制 5 MiB。
- `src/shared/video-media.ts`：视频参考图回执的 `byteLength` 仍限制 10 MiB。
- `src/shared/media-references.ts`：旧协议回退的参考图大小为 5 MiB；新协议应读取平台 runtime 的上限。

对话内嵌图片以原图 16,777,216 字节为上限，编码最大长度为 `4 * ceil(16777216 / 3)`，再加 Data URL 前缀；不要在客户端把整串编码再限制为 16 MiB。整次请求仍需小于 64 MiB。

本次开发没有执行目标数据库更新，也没有发布或重启服务器。该脚本不新增数据库表，不涉及结构迁移。

## 验证要点

- 3.8 MB 原图大小的合法 Base64 输入不再发生栈溢出。
- 对话图片刚好 16 MiB 通过，16 MiB 加 1 字节返回字段校验错误。
- 非法 Base64、内部填充符、空数据及不支持的格式仍被拒绝。
- 对话 HTTP 请求转发保持图片原文；超限不调用上游。
- 图片/视频参考上传 HTTP 边界、素材检查、缓存及运行配置下发。
- 个人头像、企业 Logo 的 16 MiB 上传；原始字节超限即使伪造 size 也不能绕过。
- 默认网页聊天附件校验仍保留自己的 10 MiB 上限，头像和 Logo 使用明确的场景上限。
- 配置更新脚本的预览、幂等、其他能力字段保留及并发冲突检查。

## 本地验证结果

使用 Node 22.23.5 完成：

- 对话、参考图上传、缓存、头像、Logo 等首批 9 组后端测试 321 项通过；后续对话 HTTP 管线、Profile 更新脚本等 4 组 116 项通过。
- 扩大媒体回归初次为 1606 项通过、9 项失败、44 项跳过。4 个失败是此次上限调整后尚未更新的旧 5/10 MiB 断言，已更新；相关 4 组复测 126 项通过（包含新增视频 Profile 16 MiB 下发验证）。上述批次存在重复测试，不应相加作为唯一测试总数。
- 剩余 5 个失败位于 `video-file-cache.security.spec.ts`：3 个 Windows 符号链接 EPERM，2 个并发缓存复用失败。使用 Jest 临时覆盖将视频参考上限恢复到旧 10 MiB，5 个用例仍失败；缓存实现文件本次未修改。没有据此宣称整组扩大回归全通过，未在 Linux 环境重跑这些用例。
- 网页 5 组测试 57 项通过，涵盖个人头像、企业 Logo、后台媒体配置工作流及相关 hooks。
- 后端、前端 TypeScript 检查通过；后端生产构建通过；`git diff --check` 通过。
- 使用真实本地 Next 页面、拦截为模拟 API 数据进行桌面 1360px 与手机 390px 截图验证，两页均显示 16 MiB，无页面异常和横向溢出。截图位于桌面 `SEP图片输入16MiB验证`。
- 未发起真实收费模型调用；未在正式环境验证新的上传边界；未执行数据库配置更新、Git 提交、推送或部署。
- 超限提示改进后，四组 HTTP 回归共 86 项通过，包含头像/Logo 真实 multipart 的 16 MiB 边界、具体中文提示、业务处理前拦截及其他错误保留。
- 参考视频提示改进后，上传服务及视频生视频 HTTP 两组测试 48 项通过；验证不同配置上限、单文件精确边界、请求总量预检及流式超限提示、上游错误保留、临时文件清理。后端类型检查及 diff 检查通过，未进行正式环境验证。
