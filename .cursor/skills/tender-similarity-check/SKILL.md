---
name: tender-similarity-check
description: 将一至五份待查投标文档与基准文档逐份比对，支持排除招标文件公共文本与过滤阈值，输出可定位的重复片段和覆盖率。
---

# 标书查重

1. 按 `roles` 校验原附件顺序，读取基准、待查文档与可选排除材料全文。定位到 PDF 页、Word 段、表格行或工作表行。文件无可读文本时记录原因，避免将未读文档记为零重复。
2. 在 momo-ai 使用 `attachments_extractDocument` 对每个 sourceId 取得 UTF-8 JSON 路径，再运行 `python scripts/compare.py --base 基准.json --targets A.json B.json --exclude 招标.json --minimum 20 --out report.json`。在其他宿主可直接传原文件路径，TXT、DOCX 使用标准库，PDF、XLSX、XLS 分别使用 pypdf、openpyxl、xlrd。用 `--names` 可覆盖真实显示名称，未提供排除材料时省略 `--exclude`。如果提取失败，生成 `{"name":"真实文件名","records":[],"unread":["实际失败原因"]}` 后传入，确保覆盖报告仍列出此文件。脚本计算有效文本中精确重复片段的字符占比。
3. 报告使用脚本计算的数据。注册脚本产出的 `report.json` 并返回真实 `resultSourceId`。保留提取阶段发现的未读页、表单与附录缺口。指标仅反映本轮上传材料的可读文本范围。
4. 工具箱与右侧「标书」提供「标书查重」。生成同类工具时保留基准文档、待查文档、排除材料、最短重复阈值、两侧证据和 Word 导出。
