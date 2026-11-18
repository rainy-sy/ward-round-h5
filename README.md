# 医院教学查房上报系统

手机 H5、Node.js 24 和 SQLite 组成的共享后端版本。支持个人账号、排班预览、四类上报、记录更正和撤销、限时补报授权、操作日志及科室统计。业务数据和媒体元信息保存到 SQLite，附件保存到文件目录。

## 本机启动

在项目根目录运行：

```powershell
npm start
```

浏览器访问 [http://127.0.0.1:8787/](http://127.0.0.1:8787/)。窗口保持运行，按 Ctrl+C 停止。默认端口由 `WARD_ROUND_PORT` 指定，默认数据库为 `.ward-round-data/ward-round.sqlite`，附件目录为 `.ward-round-data/attachments`。项目使用 Node.js 24 的内置模块，安装 Node.js 后即可启动。

| 演示账号 | 本机联调密码 | 权限 |
| --- | --- | --- |
| `admin` | `local-admin-2026` | 教务管理员，可配置排班并查看全院记录 |
| `staff-medicine` | `local-medicine-2026` | 内科上报和查看 |
| `staff-surgery` | `local-surgery-2026` | 外科上报和查看 |
| `staff-pediatrics` | `local-pediatrics-2026` | 儿科上报和查看 |

默认服务只监听本机。用普通窗口和无痕窗口可分别登录两个账号。教务可在「管理设置」建立每位人员的登录用户名、姓名、科室、角色及密码，支持停用与重置密码。密码重置或账号停用后，旧会话失效。已有账号密码持久化，修改启动环境变量不会覆盖其密码，后续修改应从管理页面执行。

上述密码用于本机首次联调。开放网络访问前，系统会检查启用的账号是否仍使用演示默认密码，管理员需先重置密码或停用对应账号。直接打开 `demo/index.html` 仍可使用独立的浏览器本地演示。

## 从排班走到统计

1. 用 `admin` 登录，在「管理设置」给儿科新增教学查房排班。固定执行日选择今天对应的星期，生效日期选今天。
2. 用另一个窗口登录 `staff-pediatrics`。进入教学查房，打开今天的儿科任务，填主题、教师，上传样例图片并提交。
3. 回到教务窗口刷新。确认任务已完成，并从数据统计进入儿科明细，打开同一条上报记录。
4. 用外科账号核对只能看到其授权范围内的任务、记录和附件。停止并重启服务后，再回查儿科记录。
5. 在详情点击「更正记录」，填写原因并保存，展开更正历史核对原值。当前方案允许本科室人员和教务更正，保留初次提交时间及按时、补报归属。原材料水印保留上传当时的信息，需要订正材料时可替换，并留存旧版本。
6. 教务可填写原因后撤销记录，历史仍可查看。教学任务按剩余有效记录重算，床头带教同周仍有有效记录时继续达标。

正常上报窗口仍为计划当天 24 小时，加次日 24 小时补报。教务可对逾期教学任务填写原因并授予一次限时补报，默认授权 48 小时，可通过 `WARD_ROUND_LATE_GRANT_HOURS` 调整。授权补报单独留痕，记录标为补报完成。

统计页分别显示「整周期完成进度」与「已到期任务完成率」。后者只使用服务器统计时点之前已结束上报窗口的任务。教师筛选针对实际记录，科室任务没有预先指定教师时，页面只显示教师的记录数量。表头可正反向排序。其他活动按实际记录次数统计，活动计划目标仍待接入。

## 手机访问配置

局域网 HTTP 可用于核对页面和选择已有文件。直接在手机浏览器录音需要被设备信任的 HTTPS。可由公司反向代理提供 HTTPS，并保持 Node 监听本机，再设置 `WARD_ROUND_PUBLIC_ORIGIN` 为实际公开地址。代理应保留该站点的 Host，写请求 Origin 必须精确匹配。HTTPS 模式的会话 Cookie 会设置 Secure。

也可由 Node 直接提供 HTTPS。以下地址和文件路径需替换为实际配置，证书须覆盖访问地址并被手机信任。

```powershell
$env:WARD_ROUND_HOST = '0.0.0.0'
$env:WARD_ROUND_PUBLIC_ORIGIN = 'https://192.168.1.20:8787'
$env:WARD_ROUND_TLS_KEY = 'C:/certs/ward-round.key'
$env:WARD_ROUND_TLS_CERT = 'C:/certs/ward-round.crt'
npm start
```

首次在独立目录初始化网络环境时，可用 `WARD_ROUND_ADMIN_PASSWORD`、`WARD_ROUND_MEDICINE_PASSWORD`、`WARD_ROUND_SURGERY_PASSWORD`、`WARD_ROUND_PEDIATRICS_PASSWORD` 设置独立初始密码。已有库应先在本机重置旧密码。防火墙、DNS、证书信任及 iOS/Android 钉钉中的实际录音仍需要在目标环境验收。

若只开放给部分测试人员，可设置 `WARD_ROUND_ALLOWED_USERS`，值为逗号分隔的用户 ID，例如 `staff-medicine,staff-surgery`。须先在本机创建或启用这些账号并设置独立密码，再启动对应入口。名单同时限制登录、会话和业务接口；网络访问的默认密码检查只针对名单内账号。未设置此变量时，保留原有账号范围和默认密码检查。空名单、无效账号或未启用账号会阻止启动。测试账号密码与本地数据库不随源码分发。

## 文件处理

首次打开旧库时，系统将已有 BLOB 附件迁入文件目录并保留附件编号，迁移失败可回滚后重试。下载支持 Range 并流式读取文件。记录更正前的附件仍可在更正历史中查看。

服务端用 ffprobe 读取视频真实时长，用 ffmpeg 输出带有教师、服务器时间和上报人水印的 MP4。视频工具可从 PATH 获取，也可设置 `WARD_ROUND_FFPROBE`、`WARD_ROUND_FFMPEG`，字体可设置 `WARD_ROUND_WATERMARK_FONT`。工具缺失时，页面会提示无法验证或处理视频，图片和音频仍可使用。图片水印在浏览器生成。当前短视频处理是同步执行，扩科前应测量高峰负载并评估后台处理队列。

## 联调接口

| 路径 | 方法 | 作用 |
| --- | --- | --- |
| `/api/session` | GET、POST、DELETE | 获取、创建、注销会话。登录字段为 `username` 和 `password` |
| `/api/state` | GET | 获取当前身份的数据快照。页面使用 `scoped=1&from=日期&to=日期`，按范围加载；`recordId`、`taskId` 支持授权深链。返回 `asOf` 作为服务器统计时点 |
| `/api/rules` | POST | 教务创建或编辑排班 |
| `/api/rules/:id` | DELETE | 教务停用排班，保留历史 |
| `/api/activity-types` | POST | 教务新增活动类型 |
| `/api/records` | POST | 科室提交上报。服务端从会话确定上报人和科室，`requestId` 用于重试去重 |
| `/api/records` | GET | 记录列表，支持日期、业务、科室、教师、活动类型及 `page/pageSize` 分页 |
| `/api/records/:id` | GET、PATCH | 查询和更正记录，更正须提交 `reason` |
| `/api/records/:id/void` | POST | 教务撤销记录，须提交 `reason` |
| `/api/tasks/:id/late-authorization` | POST | 教务授权逾期任务单次限时补报 |
| `/api/users` | POST | 教务新增、编辑、停用账号，支持 `username/name/deptId/role/password/active` |
| `/api/audit` | GET | 教务查看最近 100 条操作日志 |
| `/api/records/:id/memo` | PATCH | 保存或确认人工纪要 |
| `/api/attachments` | POST | 上传文件二进制，`X-Filename` 为 URL 编码文件名。视频传 `X-Teacher-Id`，由服务端验证教师并生成水印。教务跨科更正时传 `X-Department-Id` |
| `/api/attachments/:id` | GET、HEAD、DELETE | 授权后查看或下载，删除仅用于未关联的上传草稿 |

业务接口使用同源会话 Cookie，检查记录和附件范围。按业务错误的结构化状态及 code 返回结果。现阶段业务实体仍以 JSON 快照存入 SQLite，凭证、会话、审计和媒体元数据使用独立表。查询响应已支持范围和分页，进一步的关系表迁移与索引按实际负载推进。

自动回归命令：

```powershell
npm test
```

测试使用临时数据库，覆盖权限、密码持久化、记录更正撤销、双周排班、精确补报边界、授权补报、附件迁移和真实媒体时长。视频实际处理用例需要可用的 ffmpeg 和 ffprobe。

科室、教师资料维护、其他活动计划目标、完整台账导出、自动备份恢复、钉钉免登与工作通知、AI 转写和总结仍待实现。正式试点前应确定数据与附件的备份方式，并在测试环境恢复核对。
