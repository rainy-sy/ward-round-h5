# 医院教学查房上报系统


## 项目概述

本项目面向医院教务和科室教学人员，统一管理教学活动的计划、上报、核对和归档。教务可查看各科室的应完成任务、有效记录和补报情况。科室人员可在手机端完成上报，并将现场材料与当次活动一并保存。管理人员和上报人员通过同一套服务查看授权范围内的数据。

| 使用对象 | 主要工作 |
| --- | --- |
| 教务管理员 | 维护账号和科室权限，制定排班和活动计划，核对全院进度，处理补报及异常记录；代科室新建记录时需先选上报科室，上报人记为本人。 |
| 科室人员 | 查看本科室任务，提交记录和材料，在授权范围内更正或查询历史记录。 |
| 部署与运维人员 | 配置访问地址、初始账号、材料处理和持久化存储，维护备份与恢复。 |

## 业务流程

| 阶段 | 实际操作 | 形成的结果 |
| --- | --- | --- |
| 计划与排班 | 教务在「管理设置 → 任务」里选择周期排班、临时任务或活动目标。 | 工作台和月历显示科室待办。活动目标按有效记录累计。 |
| 科室上报 | 科室有权限的人员从任务或独立活动入口填报，选择实际带教教师，按需录音、上传材料；纪要不在上报页填写，提交后在记录详情补录，避免上报被拖慢。 | 形成一条含活动日期、带教教师、上报人和现场材料的记录。 |
| 核对与更正 | 教务查看科室进度及未完成任务，必要时授权补报。记录有误时填写原因后更正。 | 保留初次提交和更正历史，统计按有效记录计算。 |
| 统计与归档 | 教务按周期、科室、教师或活动类型查询。 | 可查看进度和趋势、导出 Excel，或下载单条记录及材料归档。 |

教学查房按科室每两周排班，床头带教按自然周统计达标情况。非教学日查房和其他教学活动支持直接上报，按各自业务类型汇总。详细规则见下方「业务规则与材料规格」。

## 访问与账号

| 使用场景 | 访问方式 | 账号说明 |
| --- | --- | --- |
| 查看页面 | 下载仓库，解压后用浏览器打开根目录的 `index.html`。 | 无需登录，可切换教务、内科、外科和儿科演示身份，数据保存在当前浏览器。 |
| 体验登录、上报与统计 | 在电脑上启动下方的独立本机服务，浏览器访问本机登录页。 | 提供 4 组演示账号和密码，覆盖 2 种角色。 |
| 已部署的业务环境 | 使用管理员提供的 HTTPS 地址，电脑和手机访问同一入口。 | 账号按实际人员开通，密码由管理员单独发放。 |

### 本机演示账号

安装 **Node.js >=22.22 <23 或 >=24 <25**。在仓库根目录新开 PowerShell，执行以下命令创建独立演示库。

```powershell
$env:WARD_ROUND_HOST = '127.0.0.1'
$env:WARD_ROUND_PORT = '8790'
$env:WARD_ROUND_DATA_DIR = Join-Path $PWD ('tmp/readme-demo-' + [guid]::NewGuid())
npm start
```

打开 [本机登录页](http://127.0.0.1:8790/)。以下密码对应新建的演示库。体验两种角色时，可分别在普通窗口和无痕窗口登录。

| 角色或科室 | 账号 | 本机演示密码 |
| --- | --- | --- |
| 教务管理员 | `admin` | `123456` |
| 科室人员 · 内科 | `teacher1` | `123456` |
| 科室人员 · 外科 | `teacher2` | `123456` |
| 科室人员 · 儿科 | `teacher3` | `123456` |

本机演示库与局域网入口使用同一套账号和统一口令 `123456`。正式部署时，通过账号管理为各账号重置独立口令，或用 `WARD_ROUND_ADMIN_PASSWORD`、`WARD_ROUND_MEDICINE_PASSWORD`、`WARD_ROUND_SURGERY_PASSWORD`、`WARD_ROUND_PEDIATRICS_PASSWORD` 在首次建库时指定口令，替换统一口令后即恢复默认口令拦截。仅内部演示且需要保留统一口令时，设置 `WARD_ROUND_ALLOW_DEMO_PASSWORD=1` 显式放行。

## 交付状态

| 事项 | 当前状态 |
| --- | --- |
| 业务联调 | 共享服务已实现排班、上报、记录更正、统计导出、权限管理和备份恢复，可在本机或已配置的局域网环境演示。 |
| 试点部署 | 远程访问需在目标网络配置服务主机和可信 HTTPS 地址。试点单位需准备科室、账号和权限清单。 |
| 院方业务确认 | 正式考核的完成率分母、补报计分口径待确认。当前统计分别展示整周期进度和已到期任务完成率。 |
| 外部系统接入 | 五个通道（钉钉扫码登录、AI 转写、AI 总结、钉钉群机器人、钉钉工作通知）的适配层与前端入口均已就绪，未配置时自动降级到账号密码登录、人工原文、本地规则草稿和待接入队列。配置环境变量后即切换真实服务，无需改代码。 |

### 试点验收

上线前由部署与业务人员在目标环境按下面的场景核对。验收应使用测试记录及附件。

1. 使用教务和两个不同科室的账号验证登录、角色权限和科室数据隔离。
2. 在手机上从排班走到上报，核对录音授权、现场材料上传、水印和回放。
3. 选同一统计范围对照页面和 Excel，抽查记录更正与单条归档。
4. 在独立实例完成一次备份导入和恢复，核对记录与附件。

### 业务规则与材料规格

<details>
<summary>查看各业务类型及通用规则</summary>

| 模块 | 功能 |
| --- | --- |
| 教学查房 | 按科室每两周排班，可选择多个执行日。月历显示待上报、待补报、补报完成等状态，点日期可看任务和记录。计划当天可上报，次日可补报，逾期由教务授予一次限时补报。当天本科室无排班时可单独新建教学记录，该记录计入记录数，应查任务数保持不变。 |
| 非教学日查房 | 无需排班，直接新建上报。可按月历、日期范围和科室查询，有独立统计。 |
| 床头带教 | 按周一至周日统计，每科室每周至少一条有效记录即达标。同周多次仍算一次达标。支持月历、周历切换，计划日可打开同周其他日期的完成记录。 |
| 其他教学活动 | 支持自主上报，也可由教务为科室发布一次指定日期的临时任务。任务当天可上报，日期过后上报标记补报。同一条有效记录可完成关联任务，并按科室、活动类型和活动日期计入对应目标次数。统计和 Excel 分别展示目标达成与临时任务完成。 |
| 现场材料 | 浏览器录音、图片、音频和短视频上传及查看，支持分片续传。共享服务为图片、视频加上带教教师、服务器处理时间和上报人水印。单张图片上限 10 MiB，音频和视频各为 50 MiB，视频最长 15 秒。 |
| 记录管理 | 查看详情和材料，填写原因后更正，保留历史版本和旧附件。教务可作废记录，系统按剩余有效记录更新任务和统计。支持人工录入现场文字、整理纪要草稿并确认，支持下载可打印的 HTML 和含材料的完整 ZIP。 |
| 数据统计 | 支持本周、本月、本季度、本年和自定义日期，按科室、教师和活动类型筛选。可看科室明细、计划进度、到期完成率、趋势和分页记录，并导出 Excel。非教学日和其他活动包括参与教师数及按当前筛选范围计算的科室占比。 |
| 管理设置 | 一级分「科室 / 教师 / 活动类型 / 任务 / 系统」五类。任务下含周期排班、临时任务、活动目标；系统下含账号、应用与接入、提醒、数据安全。支持批量排班、未来 8 周预览、编辑与停用，账号管理、操作日志与备份恢复。 |
| 提醒 | 教务可配置提醒时间和科室，后台定期检查生成待发送队列；配置钉钉工作通知后按账号绑定的员工 ID 自动发送并回查回执。 |

</details>

## 部署与运维

电脑和手机通过浏览器访问 H5，Node.js 服务负责登录、权限校验和业务处理。结构化记录保存在 SQLite，附件及备份保存在持久化数据目录。部署人员负责配置可信 HTTPS、媒体处理工具和数据目录的访问权限。

<details>
<summary>查看启动命令与配置说明</summary>

### 初始账号与密码

第一次创建正式数据目录时，部署人员为初始账号设置各自的密码。下表右列是填写实际密码的环境变量名。

| 初始账号 | 首次创建时设置密码的变量 |
| --- | --- |
| `admin` | `WARD_ROUND_ADMIN_PASSWORD` |
| `teacher1` | `WARD_ROUND_MEDICINE_PASSWORD` |
| `teacher2` | `WARD_ROUND_SURGERY_PASSWORD` |
| `teacher3` | `WARD_ROUND_PEDIATRICS_PASSWORD` |

初始账户可在创建后按实际人员调整，后续在账号管理中重置密码，重置或停用会使原会话失效。正式录入前核对初始科室和排班。

### 启动共享服务

在已配置的 Windows 主机可双击 `启动系统.bat`。可在本机的 `.ward-round-data/start-8443.local.bat` 以 `set "变量=值"` 配置公开 HTTPS 地址和媒体工具。默认证书文件位于数据目录下的 `certs/cert.pem` 和 `certs/key.pem`，旧 HTTP 端口 8787 和 8788 跳转至 HTTPS。

也可在部署终端直接设置下列变量后运行 `npm start`。示例值按实际域名、证书和持久化数据目录替换。

```powershell
$env:WARD_ROUND_HOST = '0.0.0.0'
$env:WARD_ROUND_PORT = '8443'
$env:WARD_ROUND_PUBLIC_ORIGIN = 'https://ward.example.test:8443'
$env:WARD_ROUND_TLS_CERT = 'C:/ward/config/fullchain.pem'
$env:WARD_ROUND_TLS_KEY = 'C:/ward/config/privkey.pem'
$env:WARD_ROUND_DATA_DIR = 'C:/ward/data'
npm start
```

- 图片和视频处理需要 FFmpeg、FFprobe 和中文字体。工具默认从系统 `PATH` 查找，也可用 `WARD_ROUND_FFMPEG`、`WARD_ROUND_FFPROBE` 指定路径。水印字体由 `WARD_ROUND_WATERMARK_FONT` 指定。目标机需要核对文件格式和并发上传耗时。
- 手机录音需要设备信任 HTTPS 证书并授权麦克风。
- 教务可在「管理设置 → 系统 → 数据安全」下载备份，在另一实例上传原始 `.json.gz` 后确认恢复。默认自动备份间隔 24 小时，可通过 `WARD_ROUND_BACKUP_HOURS` 设置。数据目录保存 SQLite、附件和备份。
- 提醒检查间隔由 `WARD_ROUND_REMINDER_INTERVAL_MS` 设置，默认 60 秒。教学查房授权补报默认 48 小时，可通过 `WARD_ROUND_LATE_GRANT_HOURS` 设置。
- `WARD_ROUND_ALLOWED_USERS` 可为特定访问入口配置账号名单。省略时按账号启用状态、角色、科室和应用权限控制访问。
- 单条完整 ZIP 上限 200 MiB，备份 JSON 和压缩包各有约 512 MiB 的上限。完整归档和备份可包含业务材料，按管理员权限操作。

**外部服务接入（可选，配置即启用）**

五个对接通道已内置适配层与前端入口，未配置时保持可用降级：账号密码登录、人工填原文、本地规则整理纪要、提醒只进队列不发送。拿到账号或充值为服务后，只需设置下列环境变量并重启，无需改代码。管理设置 → 系统 → 应用与接入 →「外部服务接入」可实时查看每个通道的接入状态与缺失配置项。

| 通道 | 环境变量 | 启用后的效果 |
| --- | --- | --- |
| 钉钉扫码登录 | `WARD_ROUND_DINGTALK_APP_KEY`、`WARD_ROUND_DINGTALK_APP_SECRET`、`WARD_ROUND_DINGTALK_CORP_ID`、`WARD_ROUND_DINGTALK_REDIRECT_URI` | 登录页出现「钉钉扫码登录」；教务在「外部服务接入」中把钉钉 openId 绑定到本系统账号后即可免登。回调必须带回本次扫码的 state，否则拒绝登录 |
| AI 语音转写 | `WARD_ROUND_AI_TRANSCRIBE_URL`、`WARD_ROUND_AI_TRANSCRIBE_KEY` | 记录详情 → 纪要 →「转写录音」直接把已上传录音转成文字（OpenAI 兼容 `/audio/transcriptions`） |
| AI 纪要总结 | `WARD_ROUND_AI_SUMMARY_URL`、`WARD_ROUND_AI_SUMMARY_KEY`、`WARD_ROUND_AI_SUMMARY_MODEL` | 「整理成纪要草稿」改为调用模型按院方模板生成（OpenAI 兼容 `/chat/completions`）；未配置时仍用本地规则 |
| 钉钉群机器人 | `WARD_ROUND_DINGTALK_WEBHOOK` | 管理页可发送测试通知到群里；未配置时不发送 |
| 钉钉工作通知（个人） | `WARD_ROUND_DINGTALK_APP_KEY`、`WARD_ROUND_DINGTALK_APP_SECRET`、`WARD_ROUND_DINGTALK_AGENT_ID` | 提醒队列按账号绑定的钉钉员工 ID 逐个发送工作通知，并回查发送回执；未绑定或未配置时只保留站内队列 |

> 转写和总结的地址需为 OpenAI 兼容接口；密钥只通过环境变量注入，不写入数据库或前端。钉钉扫码的账号映射与员工 ID 保存在 `app_meta`，随备份一起恢复。

</details>

## 源码结构与接口

| 路径 | 作用 |
| --- | --- |
| `index.html`、`demo/` | 静态预览入口及共享服务使用的 H5 前端。 |
| `server.js`、`backend/` | Node.js 服务入口，以及权限、业务数据、材料处理、导出和备份等模块。 |
| `test/` | 自动回归及浏览器检查脚本。 |

安装 OpenSSL、媒体工具和字体后，可用 `npm test` 运行自动回归。浏览器回归命令为 `node test/manual/browser-smoke.cjs`。

<details>
<summary>服务接口</summary>

接口均使用同源会话 Cookie，并按角色、科室和应用权限校验。

| 路径 | 方法 | 作用 |
| --- | --- | --- |
| `/api/session` | GET、POST、DELETE | 查询、创建和注销会话，登录字段为 `username/password` |
| `/api/state` | GET | 当前身份的数据快照，支持 `scoped/from/to/recordId/taskId`，返回服务器 `asOf`；管理员另有自动提醒检查状态 |
| `/api/users` | POST | 新增、编辑、停用用户，维护密码、角色及应用权限 |
| `/api/departments` | POST | 科室新增、编辑、停用 |
| `/api/teachers` | POST | 底层教师目录接口（兼容保留）。共享模式下教师名录以 `/api/users` 的科室人员账号为准，账号变更会自动重建名录 |
| `/api/activity-types` | POST | 活动类型新增、编辑、停用 |
| `/api/activity-plans` | POST | 活动目标次数及起止日期维护 |
| `/api/temporary-tasks` | POST | 教务发布、编辑或撤销未完成的临时任务，指定科室、活动类型、执行日期、主题和可选说明 |
| `/api/applications` | POST | 四个应用的名称和启停配置 |
| `/api/rules` | POST | 创建、编辑排班 |
| `/api/rules/batch` | POST | 多科室、多执行日批量排班 |
| `/api/rules/:id` | DELETE | 停用排班，保留历史 |
| `/api/reminders` | POST | 提醒规则新增、编辑、启停 |
| `/api/reminders/run` | POST | 手动检查并生成待接入队列 |
| `/api/records` | GET、POST | 筛选分页查询及提交记录，`requestId` 支持提交去重 |
| `/api/records/:id` | GET、PATCH | 查看或更正记录，更正须提交 `reason` |
| `/api/records/:id/void` | POST | 教务撤销记录，须提交原因 |
| `/api/tasks/:id/late-authorization` | POST | 对逾期教学任务授予单次限时补报 |
| `/api/records/:id/memo` | PATCH | 保存或确认人工纪要 |
| `/api/exports/records.xlsx` | GET | 按权限、筛选及排序导出 Excel |
| `/api/records/:id/export` | GET | 下载可打印的文字版 HTML |
| `/api/records/:id/archive` | GET | 下载含当前版本材料的完整 ZIP |
| `/api/uploads` | POST | 建立分片上传会话，提交名称、MIME、大小、SHA-256、科室及教师 |
| `/api/uploads/:id` | GET、DELETE | 查询续传进度或丢弃上传会话 |
| `/api/uploads/:id/parts/:n` | PUT | 提交编号分片 |
| `/api/uploads/:id/complete` | POST | 合并校验材料，执行服务端水印处理 |
| `/api/attachments` | POST | 直接上传二进制，文件名头为 URL 编码的 `X-Filename`；图片和视频需要 `X-Teacher-Id`，跨科管理员需要 `X-Department-Id` |
| `/api/attachments/:id` | GET、HEAD、DELETE | 授权查看、下载或删除未关联草稿 |
| `/api/audit` | GET | 教务查看最近 100 条操作日志 |
| `/api/backups` | GET、POST | 查询和创建备份 |
| `/api/backups/import` | POST | 上传原始 `application/gzip` 备份包并校验入库 |
| `/api/backups/:id/download` | GET | 下载备份包 |
| `/api/backups/:id/restore` | POST | 提交确认内容后恢复备份 |

</details>
