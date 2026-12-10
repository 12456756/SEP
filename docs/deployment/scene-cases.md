# 场景案例部署

案例从「平台后台 → 公告旁的场景案例」管理，公开地址是 `/cases`。管理员可以先保存文字草稿，再上传并预览素材，最后发布。编辑已发布内容需要再次发布才会替换线上版本。

1. 发布前在测试库应用新的 Prisma 迁移。生产库按现有 SEP schema release 流程执行迁移，确认迁移成功后再启动新应用。
2. 生产运行镜像需有 `ffmpeg` 和 `ffprobe`。继续挂载 `/www/sep/uploads:/app/uploads`，案例文件默认位于 `/www/sep/uploads/scene-cases`。备份时同时保留 PostgreSQL 与此目录；恢复环境的 Redis 和文件目录必须独立于正式环境。
3. 在正在使用的 Caddy 配置中应用仓库 `deploy/standalone/Caddyfile` 的 `scene_case_upload` 匹配和处理块，以及对应的 `ordinary_body` 路径排除。后端目标使用当前部署的容器名。常规应用发布会更新服务地址，但保留入口规则，不能只提交模板就当作生产已生效。校验并加载 Caddy 配置后，再开放后台上传。
4. 用一个带明显第一帧的测试 MP4 做验收：后台上传、生成封面、保存草稿、发布；游客进入案例页前后确认视频请求只在点播放后出现，拖动可获得 `206`，下架后用同一地址重新发请求得到 `404`。

| 环境变量 | 默认值 | 配置位置 |
| --- | ---: | --- |
| `SCENE_CASE_VIDEO_MAX_BYTES` | 209715200（200 MiB） | 后端和 Caddy |
| `SCENE_CASE_COVER_MAX_BYTES` | 10485760（10 MiB） | 后端和 Caddy |
| `SCENE_CASE_UPLOAD_CONCURRENCY` | 2 | 后端，各实例统一 |
| `SCENE_CASE_PROCESS_CONCURRENCY` | 1 | 后端，各实例统一 |
| `SCENE_CASE_FFMPEG_THREADS` | 1 | 后端 |

上传是单文件请求，后台在处理队列中检查 MP4 的 H.264、yuv420p 和可选 AAC 音频，提取视频第一帧，不做整片转码。不兼容的文件需先转换再上传。视频和图片文件不进入 Redis，队列只传文件记录 ID；发布状态保存在 PostgreSQL。未被草稿或已发布版本使用的文件会在 24 小时后进入清理。
