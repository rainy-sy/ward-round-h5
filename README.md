# 医院教学查房上报系统

**当前版本 v0.3.3 · 手机 H5 与共享后端**

医院教务用这套系统安排各科室的教学任务，科室人员用手机记录活动并提交现场材料。教务能在同一系统里核对哪些任务已完成、哪些需要补报，以及每条记录对应的材料。

## 先看一次查房怎么走完

1. **教务安排任务。** 在「管理设置 → 周期配置」勾选科室和执行日，确认未来排班后保存。工作台会显示近期任务。
2. **科室在手机上报。** 从工作台点开本科室任务，选带教教师、填写主题，按需录音或上传照片、视频后提交。到期仍未完成的教学查房，可以由教务授权补报。
3. **教务核对结果。** 在「数据统计」按日期和科室查完成情况，点开记录看现场材料。需要留档时可下载 Excel 或单条记录归档。更正会保留原版本和修改原因。

教学查房和床头带教按排班跟进。非教学日查房和其他教学活动可直接上报，各自统计。一个人演示时，可用普通窗口登录教务账号，无痕窗口登录科室账号，操作同一套数据。

## 怎么打开

| 想做什么 | 打开方式 |
| --- | --- |
| 先看界面 | 下载仓库并解压，用浏览器打开根目录的 `index.html`。页面顶部可切换教务管理员、内科、外科和儿科四种演示身份，无需输入密码。页面数据保存在当前浏览器。 |
| 在电脑上体验实际登录、上报和统计 | 按下方步骤启动独立的本机演示库，使用四组演示账号。 |
| 在手机上使用已部署的系统 | 从管理员处领取系统 HTTPS 地址、账号和密码。科室人员按科室和应用授权访问，教务可以查看全院进度。 |

### 电脑本机体验

安装 **Node.js >=22.22 <23 或 >=24 <25**，在仓库根目录新打开一个 PowerShell 窗口，运行以下命令。每次执行都创建一个独立的新库，便于从同一组示例账号开始。

```powershell
$env:WARD_ROUND_HOST = '127.0.0.1'
$env:WARD_ROUND_PORT = '8790'
$env:WARD_ROUND_DATA_DIR = Join-Path $PWD ('tmp/readme-demo-' + [guid]::NewGuid())
npm start
```

浏览器打开 [本机登录页](http://127.0.0.1:8790/)。默认有 **4 个账号、4 个独立密码、2 种角色**。表中的密码用于按上面步骤启动且沿用默认口令的本机新库。

| 角色或科室 | 账号 | 本机演示密码 |
| --- | --- | --- |
| 教务管理员 | `admin` | `local-admin-2026` |
| 科室人员 · 内科 | `staff-medicine` | `local-medicine-2026` |
| 科室人员 · 外科 | `staff-surgery` | `local-surgery-2026` |
| 科室人员 · 儿科 | `staff-pediatrics` | `local-pediatrics-2026` |

已部署系统的账号数量按实际人员配置，由教务通过「管理设置 → 系统管理 → 账号管理」新增、停用和重置密码。实际账号的口令由管理员单独发放，外部访问入口会拒绝仍使用演示默认口令的数据库。

## 当前可以交付到哪一步

当前版本可在共享服务里走通排班、上报、统计和归档，电脑和手机使用同一套账号与记录。教务可维护账号权限、查操作日志，并执行备份或异机恢复。

现阶段可以在本机或已配置的局域网环境演示。给领导远程查看时，需要将服务部署到对方可访问的主机，并使用受信任的 HTTPS 地址。

- **待接入** 钉钉免登、钉钉工作通知、AI 语音转写和结构化总结。当前使用账号密码、站内任务提醒和人工纪要。
- **待院方确认** 正式考核采用的完成率和补报计分口径。系统已展示整周期进度和已到期任务完成率。

<details>
<summary>查看业务规则与材料规格</summary>

| 模块 | 功能 |
| --- | --- |
| 教学查房 | 按科室每两周排班，可选择多个执行日。月历显示待上报、待补报、补报完成等状态，点日期可看任务和记录。计划当天可上报，次日可补报，逾期由教务授予一次限时补报。当天本科室无排班时可单独新建教学记录，该记录计入记录数，应查任务数保持不变。 |
| 非教学日查房 | 无需排班，直接新建上报。可按月历、日期范围和科室查询，有独立统计。 |
| 床头带教 | 按周一至周日统计，每科室每周至少一条有效记录即达标。同周多次仍算一次达标。支持月历、周历切换，计划日可打开同周其他日期的完成记录。 |
| 其他教学活动 | 按活动类型上报，填写主题和参与人员。教务可配置活动类型、科室目标次数与计划日期，查看计划达成率。 |
| 现场材料 | 浏览器录音、图片、音频和短视频上传及查看，支持分片续传。共享服务为图片、视频加上带教教师、服务器处理时间和上报人水印。单张图片上限 10 MiB，音频和视频各为 50 MiB，视频最长 15 秒。 |
| 记录管理 | 查看详情和材料，填写原因后更正，保留历史版本和旧附件。教务可作废记录，系统按剩余有效记录更新任务和统计。支持人工录入现场文字、整理纪要草稿并确认，支持下载可打印的 HTML 和含材料的完整 ZIP。 |
| 数据统计 | 支持本周、本月、本季度、本年和自定义日期，按科室、教师和活动类型筛选。可看科室明细、计划进度、到期完成率、趋势和分页记录，并导出 Excel。非教学日和其他活动包括参与教师数及按当前筛选范围计算的科室占比。 |
| 管理设置 | 管理科室、账号、应用启停及个人权限。带教教师名单随科室账号更新。支持批量排班、未来 8 周预览、编辑与停用。查看操作日志，创建、下载、导入和恢复备份。 |
| 提醒 | 教务可配置提醒时间和科室，后台定期检查并生成待发送队列。 |

</details>

## 部署与运维

共享服务用 Node.js 运行，业务数据存入 SQLite，现场材料和备份放在持久化数据目录。部署人员负责 HTTPS、初始账号和媒体工具配置。

<details>
<summary>查看启动命令与配置说明</summary>

### 正式账号怎样设置密码

第一次创建正式数据目录时，部署人员为初始账号设置各自的密码。下表右列是填写实际密码的环境变量名。

| 初始账号 | 首次创建时设置密码的变量 |
| --- | --- |
| `admin` | `WARD_ROUND_ADMIN_PASSWORD` |
| `staff-medicine` | `WARD_ROUND_MEDICINE_PASSWORD` |
| `staff-surgery` | `WARD_ROUND_SURGERY_PASSWORD` |
| `staff-pediatrics` | `WARD_ROUND_PEDIATRICS_PASSWORD` |

初始账户可在创建后按实际人员调整，后续在账号管理中重置密码，重置或停用会使原会话失效。正式录入前核对初始科室和排班。

### 共享服务怎么启动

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
- 教务可在「管理设置 → 系统管理」下载备份，在另一实例上传原始 `.json.gz` 后确认恢复。默认自动备份间隔 24 小时，可通过 `WARD_ROUND_BACKUP_HOURS` 设置。数据目录保存 SQLite、附件和备份。
- 提醒检查间隔由 `WARD_ROUND_REMINDER_INTERVAL_MS` 设置，默认 60 秒。教学查房授权补报默认 48 小时，可通过 `WARD_ROUND_LATE_GRANT_HOURS` 设置。
- `WARD_ROUND_ALLOWED_USERS` 可为特定访问入口配置账号名单。省略时按账号启用状态、角色、科室和应用权限控制访问。
- 单条完整 ZIP 上限 200 MiB，备份 JSON 和压缩包各有约 512 MiB 的上限。完整归档和备份可包含业务材料，按管理员权限操作。

</details>

## 开发与接口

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
| `/api/activity-plans` | POST | 活动计划目标及起止周期维护 |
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
