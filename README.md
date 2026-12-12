# Mina W&B

独立查看和比较训练实验的指标、日志、媒体与评估图表。使用 Poetry 管理 Python 后端，使用 pnpm、React 和 Vite 构建浏览器界面。

## 界面设计

[Mina Wandb · 训练可视化](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=2-52) 收录桌面白垣和苍渊、手机工作台及运行抽屉。画板共用双主题变量和可复用组件，曲线使用 Richiamo 运行的训练数据。

[几何 Logo](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=9-67)包含白垣、苍渊、单色标志和 16、24、32 px 检查稿。[面板交互设计](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=49-1927)覆盖卡片、拖拽、高亮、全屏和平滑设置。

桌面左侧通过眼睛图标切换运行的可见性，色点对应图表中逐运行曲线的颜色。右侧搜索并查看指标。顶栏、搜索控件和运行表头固定，运行列表和指标内容各自滚动。手机以单列呈现指标，从顶栏打开同一运行列表。同一主题内两栏及抽屉共用主背景，运行区域以细线区分。白垣使用石素，苍渊使用深渊。

## Project 与 Run

Mina 的「运行记录」通过训练曲线与运行比较按需使用同源 `/visual-engine/` 嵌入同一份前端。通过 Mina 访问时沿用当前登录会话，任务 Project 可按账号保存命名视图和默认项；复制的工作区链接保留 Mina 外框，分享链接仅展示发布时的快照。

首页列出 Projects，可创建 Project、修改其说明和批量删除 Project。运行从所属工程打开与比较。Project 由 `entity/project` 标识。原有 Run 自动归入其历史 Project，Mina 提交时继续用训练任务 ID 作为 Project。点击运行名称后可切换「图表」「概览」「模型」和「日志」。「概览」显示配置、指标摘要与登记信息，「模型」显示该运行上报的模型结构，「日志」显示训练控制台输出。工作台默认显示项目内所有 Run，可通过眼睛按钮调整比较范围。同一 Run 在色点、图例、曲线和分享页使用相同的数据色，切换主题时使用对应的深浅版本。

独立版根路径展示「训练可视化」封面，点击「进入项目目录」打开 `/projects`。目录显示实际项目数、运行数和各项目的最近运行时间，默认按最近运行从新到旧排列。桌面点击列头排序，窄屏使用排序下拉菜单。列表和目录工具栏随整页滚动。目录支持按工程名或 `entity/project` 搜索、收藏、行内管理、批量删除及复制工作台链接。收藏保存在当前浏览器，目录的搜索、筛选和排序在同一标签页恢复。嵌入 Mina 时，Projects 入口回到宿主的统一训练工程目录。

工程目录、Run 状态和训练曲线会在服务收到更新后自动同步。每个标签页共用一条 SSE 连接，断开时每 4 秒补查，重连后重新对齐数据。

「图表」使用上报字段最后一个 `/` 前的完整前缀作为分区名，例如 `eval_set/validation/loss` 对应 `eval_set/validation`。根挂载点指标 `System/disk./…` 归入 `System`。没有 `/` 的字段直接使用原名。

Project 工作台汇总可见 Run 上报的所有面板。相同字段的标量曲线按 Run 配色叠加，同名且同类型的媒体和表格在一张卡片内比较。步次可以逐 Run 选择，报告和面板分享会保存各 Run 的独立样本。

[查看 Projects 目录设计](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=105-650) · [查看 Project 工作台设计](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=28-560) · [查看 Run 详情设计](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=28-276)

## 独立版实验管理

[实验管理升级 V2 设计](https://www.figma.com/design/yhGebxKa052rVX5DffbCkv?node-id=258-45) 使用演示数据。工程内保留概览、工作台、运行三个入口，旧链接中的 `projectView=comparison` 仍可打开运行表格。Mina 宿主使用原有接口。

- 进入「运行」后，可按名称或 ID 搜索，组合筛选条件，按列分组并计算均值。按住 Shift 点击列名进行多列排序。拖动表头调整顺序，拖动右边界调整宽度。列设置支持固定和恢复默认。命名视图保存在当前浏览器，勾选和滚动位置在当前页面内按工程保留。
- 选择运行后可批量管理标签、归档或恢复。归档仅从默认运行列表隐藏实验。勾选和导出支持最多 10,000 条指定记录，导出全部匹配项时直接使用服务端查询。CSV 保留原始数值。比较差异支持 2 至 50 条运行，可切换基线、只看差异或导出矩阵。
- 「在工作台查看」将选择带入曲线看板。工作台搜索只定位运行，点击「仅显示匹配项」才改变绘图范围。固定控制列表顺序，眼睛控制曲线显隐，比较基线独立设置。
- 「主指标」按工程设置优化方向、精度和百分比单位。百分比将原始值乘 100，筛选仍使用原始值。最终值取最后上报的原始点，最佳值取最小值或最大值，相同极值使用首次出现的训练步次。均值按有效数据点计算。SDK 摘要可以单独上报，与历史统计分开显示。
- 首次启动时，服务分批回填历史统计，重启可从已提交的进度继续。训练历史与系统采样独立计数。升级前请用 SQLite 在线备份保存数据库。回退可先恢复旧服务和前端，保留新增表及升级后的训练记录。

工程接口以 `/mina/api/v1/projects/{entity}/{project}` 为前缀。使用 `GET /run-fields` 查看字段类型、覆盖率和管理能力，使用 `POST /runs/query`、`/runs/compare` 和 `/runs/export` 查询、对比及导出。主指标使用 `GET/PUT /metric-settings`。批量操作使用 `POST /runs/batch`，单条运行编辑使用 `PATCH /mina/api/v1/runs/{id}/metadata`。

额外可公开的标量配置字段通过服务环境变量 `MINA_WANDB_EXTRA_CONFIG` 显式指定，多个字段名用逗号分隔，仅对后续上报生效。额外字段、标签和备注不写入旧分享快照。请勿将密钥、身份凭据或私有路径作为实验元数据上传。在配置管理凭据的实例中，运行元数据、批量操作和主指标写入需提供管理凭据。运行表格的「只读」入口可在当前页面内临时验证凭据。请使用可信网络与加密连接。

### 验证

后端使用 `poetry run pytest -q`。前端执行 `pnpm --dir src/web lint` 和 `pnpm --dir src/web build`。执行 `pnpm --dir src/web test:e2e` 会使用临时数据库在本机 18174 端口启动测试服务，优先使用系统 Chromium，也可通过 Playwright 安装 Chromium。

## 面板、告警与报告

将鼠标移到面板上可显示顶部操作。拖动左上角的六点手柄可排序或跨分区移动，悬停图例可突出对应曲线。项目工作台的全屏视图保留运行列表并支持切换相邻面板，点击右上角叉号或按 Escape 退出。

项目和运行详情标题栏的齿轮共享项目平滑设置。面板可在「显示」中继承、关闭或覆盖平滑，设置中会实时预览。面板菜单支持曲线摘要、告警、分享、报告和下载。CSV 包含原始数据点，SVG 和 PNG 使用当前图表设置。

独立工作台的面板布局、报告草稿和阈值规则保存在当前浏览器。重新打开工作台时，告警按上报偏移补查新指标。生成的分享链接固定当时的运行、面板参数和指标数据，可用其他浏览器打开。

## 本地使用

使用 Python 3.10、Poetry、Node.js 和 pnpm。首次执行：

```bash
poetry env use python3.10
poetry install --extras dev
pnpm --dir src/web install --frozen-lockfile
pnpm --dir src/web run build
```

`poetry run mina-wandb serve` 在 `127.0.0.1:18013` 启动后端与网页。
可用 `MINA_WANDB_DB` 配置 SQLite 文件，默认 `data-bin/experiments.sqlite3`。
VS Code 后端调试会自动构建前端。默认允许直接登记和上报，请将服务部署在可信内网。

当前开发环境直接运行 `poetry run mina-wandb serve --host 0.0.0.0 --port 18013`。
开发进程使用 `data-bin/experiments.sqlite3` 保存训练指标，内网可通过宿主机 IP
与端口 `18013` 打开独立工作台。Mina 后端通过回环地址读取指标，训练容器通过其网络的宿主机网关写入。

嵌入 Mina 时沿用宿主顶栏与主题。运行详情的「工作台操作」提供 Project 导航、个人视图及复制 Run 链接。比较工作区在图表工具区提供 Projects 和报告入口，手机可打开运行列表。

## API 与 W&B SDK

在训练环境安装 `wandb==0.28.0`，运行[最小上报示例](examples/wandb-report/README.md)时只需设置 `WANDB_BASE_URL`。
调用 `wandb.init()` 时，服务会自动创建所需的 Project 和 Run。示例在 SDK 初始化时提供固定占位值，服务在内网模式下不校验此值。

自研业务接口统一使用 `/mina/api/v1`。升级时将旧业务路径 `/api/v1/…` 替换为 `/mina/api/v1/…`。
Mina 浏览器端可继续请求宿主的 `/visual-engine/api/v1/…`，由 Mina 代理转发到引擎的新前缀。Mina 服务端的 Project 目录、指标读取和 Run 登记直接调用新前缀。
官方 W&B SDK 和 CLI 继续使用同一服务基地址及原有 `/graphql`、`/files/…/file_stream`、`/sdk-files/…`、`/sdk-table-data/…` 协议路径。

使用 `POST /mina/api/v1/runs` 预先登记运行，提交 `id`、`project`、可选 `entity`（默认 `mina`）和显示名 `name`。若部署时同时设置 `MINA_WANDB_SECRET` 和 `MINA_WANDB_ADMIN_KEY`，该实例仍沿用管理凭据登记与逐 Run 写入鉴权。
同一 `entity/project` 下登记多个 Run 时，服务复用已有 Project。SDK 日志中的 Project 与 Run 链接可直接打开网页。[查看已实现的 SDK 可视化与兼容范围](docs/sdk-visualizations.md)

`GET /mina/api/v1/runs`、`/mina/api/v1/runs/{id}`、`/metrics` 和
`/series` 提供无需凭据的只读查询。
Run 列表可同时使用 `entity` 和 `project` 查询参数限定归属。
Project 目录使用 `GET /mina/api/v1/projects`，支持 `search`、`cursor` 和 `limit`。
`GET /mina/api/v1/projects/summary` 返回项目总数、运行总数和最近运行的 ID、名称及项目归属。
`POST /mina/api/v1/projects` 创建 Project，接受 `entity`（默认 `mina`）、`project` 和可选的 `description`。工程名即 `project`，允许 1–128 个英文字母、数字、下划线或短横线，同一 Entity 中不得重名。
`GET /mina/api/v1/projects/{entity}/{project}` 查询详情，`PUT` 同一路径更新 `description`。读接口的兼容字段 `name` 等于 `project`。这些 Project 操作无需凭据。
`series` 请求需要 `metric`，可选 `start_step`、`end_step`、
`cursor` 和 `limit`。返回的 `next_cursor` 为下一页游标。
`GET /mina/api/v1/events` 为浏览器提供 `sync`、`projects` 和 `run` 通知，实际数据仍由上述查询接口返回。当前单进程服务在提交写入后发布通知。反向代理应关闭此路径的响应缓冲，并允许 SSE 长连接。
`POST /mina/api/v1/shares` 创建面板或报告快照，接收 `kind`、`title`、运行 ID 列表 `runs` 和 `panels`，返回查看路径。每份快照最多保存 50,000 个数据点。`GET /mina/api/v1/shares/{share_id}` 读取固定快照，持有链接即可访问。可视化接口使用 `/mina/api/v1/runs/{id}/visuals`、`/visual-samples`、`/visual-table`、`/visual-asset` 和 `/logs`。
`poetry run pytest` 包括真实官方 SDK 的网络写入测试。
