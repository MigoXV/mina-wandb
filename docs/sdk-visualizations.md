# W&B SDK 可视化兼容清单

以仓库锁定的 W&B SDK 0.28.0 为基准。对照 SDK 的 `wandb/sdk/data_types`、`wandb/plot`、`wandb/sdk/internal/file_stream.py` 和指标定义的序列化方式。训练进程继续使用官方 SDK，网页由 Mina Wandb 提供。

| SDK 数据或操作 | Mina Wandb 中的行为 |
| --- | --- |
| `run.log` 数值、`define_metric`、`run.summary` | 时间序列、指标横轴、隐藏指标选项和 Overview 摘要。指标以 Run 为单位更新，可以在 Project 工作台跨 Run 比较。 |
| `wandb-events.jsonl`、训练输出 | `System` 分区记录 SDK 上报的数值系统指标，Logs 展示控制台输出并支持分页。 |
| `wandb.Image` | 单张或批量图片、说明文字、可切换的边界框和掩码。对 SDK 已上传、因过期步次缺少历史引用的直接图片，在训练结束后从上传记录恢复面板。 |
| `wandb.Audio`、`wandb.Video` | 原生播放控件、样本步次、GIF 预览。音视频编码由访问时的浏览器解码。 |
| 文本、`wandb.Html` | 纯文本预览和沙箱 HTML 浏览。HTML 预览支持随载荷发送的静态内容。 |
| `wandb.Histogram`、`wandb.plot.histogram` | SDK 分桶或表格数值的分布图。 |
| `wandb.Table`、增量表、连接表、分片表 | 分页浏览行及嵌入的图片、音频、视频与 HTML。同一 Run 的增量按 SDK 给出的引用合并，连接按列匹配，分片从表格所属清单读取。每次最多展示 10,000 行。 |
| `wandb.plot.line`、`line_series`、`scatter`、`bar` | 面板从 SDK 表格和字段配置生成折线、散点或柱图；可查看源表。 |
| `wandb.plot.confusion_matrix`、`roc_curve`、`pr_curve` | 交互式混淆矩阵、按真实类别行归一化、ROC 与 PR 曲线。Ultralytics 原生回调的四组 `area-under-curve` 也使用同一表格渲染入口。 |
| SDK 传统 `visualize` 面板 | 常见数值类面板使用内置渲染；其他面板可直接查看源表。 |
| `wandb.plot_table` 自定义面板 | 支持由 Mina 随前端内置的 Vega-Lite 模板。按 `组织/模板名/版本` 将模板命名为 `src/web/src/visual-specs/组织__模板名__版本.json`，编译后可通过该 ID 引用。远程面板定义只显示源表。 |
| Plotly、Bokeh | Plotly 支持本地常用序列。Bokeh 支持与随前端发布的 BokehJS 3.9 系列兼容、无需外部数据或自定义脚本的图表。 |
| 模型 Graph、`wandb.Object3D`、`wandb.Molecule` | 模型节点、上下游连接和节点属性；可旋转的点云、独立网格、受浏览器支持的分子模型。外部纹理、外部资源引用及非几何的 Babylon 场景内容需用原始工具查看。 |
| 面板、区块和分享 | 使用白垣、苍渊原有配色。支持搜索和 `/正则/`、分区置顶和排序、面板添加和移动、撤销重做、全屏与报告。分享快照持有发布时的曲线数据、选中步次和本地媒体。 |

表格的 Artifact 协议仅承载当前 Run 的可视化数据及嵌入媒体。项目范围之外包括模型文件和版本库、通用文件存储、训练控制、Sweeps、Weave 和远端交互式评估对象。

## 验证方式

- `poetry run pytest` 启动测试服务，以真实 W&B SDK 验证写入、媒体读取、曲线表、分页、增量、连接和分片表、日志及删除后的共享快照。
- Ultralytics YOLO11n 在 CPU 上使用 COCO8 完成 3 个 Epoch，使用原生 W&B 回调。验收内容覆盖 loss、mAP、验证图片、混淆矩阵、四组评估曲线及日志。使用 SDK 日志内的 Run 和 Project 链接进入页面。
- 通过浏览器验证图片的 SSE 更新、混淆矩阵归一化、图表工作区、跨主题布局以及 Plotly、Bokeh、Vega-Lite、模型结构、点云和 PDB 分子预览。
