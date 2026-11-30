# 标书审查工作台

AI 对话的界面模式识别创建标书审查工具的请求，并加载内置的可编辑 HTML 模板。右侧「工具」也提供常驻入口。两处共用页面、执行配置和报告组件。用户可把空白模板直接保存到工具箱，随后修改页面及执行设置。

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
  Harness -->|提取结果| Select
  Harness -->|结构化报告| Report[风险与缺漏 / 逐项审查 / 覆盖范围]
  Report --> History[项目与工具范围内的历史报告]
  Report --> Export[报告工具栏 / Word 导出]
  Template --> Library[工具箱模板副本]
```

招标和投标文件分别选择，每组最多 5 份 PDF 或 DOCX，单份 10 MB，两组合计 50 MB。提取只提交招标文件。正式审查提交两个角色的文件和勾选结果，记录招标与投标两边的出处及无法核验的材料。宿主校验报告章节和已选条款覆盖范围，按完整数据导出 Word。

界面在任务运行时保留文件选择和勾选，失败或停止后可再次提交。最近 5 份完成的报告按项目与工具保存，原件仍通过 SourceRef 管理。
