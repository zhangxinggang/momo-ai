# 标书审查工作台

AI 对话的界面模式识别创建标书审查工具的请求，并加载内置的可编辑 HTML 模板。旧版内置卡片在原回复位置加载新版四步视图。右侧「工具」也提供常驻入口。两处共用页面、执行配置和报告组件。用户可把空白模板直接保存到工具箱，随后修改页面及执行设置。

```mermaid
flowchart LR
  Chat[界面模式的标书审查请求] --> Template[标书审查 HTML 模板]
  Tools[对话工作台-工具] --> Template
  Template --> Sandbox[页面沙箱 / 操作桥接]
  Tender[招标文件] --> Extract[提取带出处的审查项]
  Sandbox --> Extract
  Extract --> Select[确认并勾选审查项]
  Bid[投标文件] --> Compare[核对投标响应]
  Tender --> Compare
  Select --> Compare
  Extract -->|原件 SourceRef| Harness[Harness / 当前模型]
  Compare -->|原件、角色及审查项| Harness
  Harness -->|直接 JSON 或本轮结果产物| Validate[宿主解析和校验]
  Validate -->|分类清单与条款依据| Select
  Validate -->|逐项报告| Report[问题筛选 / 双边原文 / 覆盖范围]
  Bid -->|原件 SourceRef| Report
  Tender -->|原件 SourceRef| Report
  Report --> History[项目与工具范围内的历史报告]
  Report --> Export[报告工具栏 / Word 导出]
  Template --> Library[工具箱模板副本]
```

招标和投标文件分别选择，每组最多 5 份 PDF 或 DOCX，单份 10 MB，两组合计 50 MB。提取只提交招标文件。正式审查提交两个角色的文件和勾选结果，记录招标与投标两边的出处及无法核验的材料。宿主校验报告章节和已选条款覆盖范围，按完整数据导出 Word。

界面按上传、提取与确认、执行和结果四步展示。执行失败或停止后保留文件选择和勾选，可返回或再次提交。报告按问题状态筛选，使用原件面板核对招标和投标依据；未勾选项在报告中列为非本次范围。最近 5 份完成的报告按项目与工具保存，报告与文件角色、未选条款一同保存，原件仍通过 SourceRef 管理。
