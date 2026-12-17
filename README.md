# 医院教学查房系统 · 工程交接

本分支是交接源码，不是医院生产验收版本。正式入口只启动共享服务，不提供静态演示、局域网邀请、模拟通讯录或固定录音总结。不复制原电脑上的数据库、患者材料、账密、证书或日志。

## 1. 部署

1. 安装 Node.js 24 LTS（依赖同时声明支持 Node.js 22.22+ 的 22 系列）、MySQL 8.4、FFmpeg、FFprobe 和能显示水印文字的中文字体。运行 `npm ci`。
2. 为系统建立独立的空业务库，字符集 `utf8mb4`、排序规则 `utf8mb4_bin`。应用账号授予该库 SELECT、INSERT、UPDATE、DELETE、CREATE、REFERENCES；不要用数据库管理员账号。接已有业务库之前先备份。不要指向演示库。
3. 分别复制 `config/mysql.example.json` 和 `config/production.env.example` 到仓库之外，填写真实连接配置。MySQL JSON 要求 `host`、数字 `port`、`database`、`user`、`password`；远程 TLS 可配置 `caFile`，本机 RSA 公钥可配置 `publicKeyFile`。配置与备份应限运行账号和管理员读取。
4. 配置持久化 `WARD_ROUND_DATA_DIR`、MySQL JSON 的绝对路径 `WARD_ROUND_MYSQL_CONFIG` 和院内可信 HTTPS 地址 `WARD_ROUND_PUBLIC_ORIGIN`。推荐 Node 监听 `127.0.0.1`，由同机反向代理终止 HTTPS 并保留原始 Host；代理开启上传大小和超时支持。Node 若直接为局域网提供 HTTPS，改用 `0.0.0.0` 并配置 `WARD_ROUND_TLS_CERT`、`WARD_ROUND_TLS_KEY`。手机实录要求浏览器信任证书并授权麦克风。
5. 空库首次启动时，设置真实初始科室名 `WARD_ROUND_INITIAL_DEPARTMENT`，从秘密管理服务注入至少 16 字符的独立 `WARD_ROUND_ADMIN_PASSWORD`。只创建 `admin` 与该科室，不写入样例账号、排班、草稿或记录。首次登录成功后移除引导密码配置。已有库不重置账号。
6. 启动：`node --env-file="/absolute/path/to/production.env" server.js`。如由部署平台直接注入环境变量，执行 `npm start`。

## 2. 维护与数据

- `web/`：H5 和前后端共用的业务规则；`server.js`：HTTP 入口和接口；`backend/`：权限、业务数据、媒体、导出、集成；`scripts/`：正式启动及历史库迁移；`test/`：自动测试和合成数据。
- MySQL 保存账号、权限、业务记录、附件索引和审计；附件与服务生成的备份放在持久化目录。备份与恢复必须同时核对数据库和附件。不要把生产备份放进 Git。
- 旧 SQLite 迁移：在停旧服务、完成备份并确认目标业务库为空后，设置 `WARD_ROUND_MYSQL_CONFIG`，运行 `node scripts/migrate-mysql.cjs <原数据目录> <新数据目录>`。迁移工具不会覆盖非空业务库。登录会话、未完成上传和历史备份不迁移。迁移后先在隔离环境验收账号、附件和报表。
- 回归测试：`npm test`。测试使用临时目录和合成数据；媒体测试需要 FFmpeg / FFprobe。不要向测试注入业务库连接、患者材料或正式集成凭据。

## 3. 外部集成与待验收

| 功能 | 参数/接口 | 交接状态 |
| --- | --- | --- |
| 录音转写 | `WARD_ROUND_AI_TRANSCRIBE_URL`、`WARD_ROUND_AI_TRANSCRIBE_KEY`；听搭适配可注入 `startServer({ transcribeWithTindamate })` | 接口和流程保留，院内真实听搭未联调；未配置时可以回听录音或手填总结，不显示固定示例。 |
| AI 结构化总结 | `WARD_ROUND_AI_SUMMARY_URL`、`WARD_ROUND_AI_SUMMARY_KEY`、`WARD_ROUND_AI_SUMMARY_MODEL` | 使用获准的兼容服务或转写服务返回的结构化总结；真实音频端到端待验收。 |
| 钉钉通讯录 | `WARD_ROUND_DINGTALK_DIRECTORY_URL`、`WARD_ROUND_DINGTALK_DIRECTORY_TOKEN` | 只读接口返回 `departments` 和 `teachers`；教师需含 `id`、`name`、`deptId`，可含 `title`。真实组织及同步待验收。新增人员走通讯录。 |
| 钉钉免登、提醒和 Excel 文件消息 | `WARD_ROUND_DINGTALK_CORP_ID`、`WARD_ROUND_DINGTALK_AGENT_ID`、`WARD_ROUND_DINGTALK_APP_KEY`、`WARD_ROUND_DINGTALK_APP_SECRET`；免登按需配置 `WARD_ROUND_DINGTALK_REDIRECT_URI` / `WARD_ROUND_DINGTALK_SDK_PATH` | 本地 Excel 下载逻辑保留；企业权限、免登和真实消息送达待验收。 |

部署后至少走通：教务建排班 → 科室教师上报 → 核对正常/逾期状态和统计 → Excel 下载、附件权限、手机录音/相册权限 → 备份恢复。正式录音只接组织批准的服务，先用合成音频测试；AI 纪要要人工核对。
