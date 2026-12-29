# Markdown 组件与资源

```mermaid
flowchart LR
  Chat["聊天 MarkdownRenderer"] --> Preview["MdPreview"]
  File["文件编辑器"] --> Edit["MdEditor"]
  Edit --> Source["CodeMirror 源码"]
  Edit --> Rich["Tiptap 富文本"]
  Source <-->|Markdown| Rich
  Preview --> Render["Markdown 解析与预览"]
  Source --> Render
  Render --> Code["highlight.js 和本地主题"]
  Render --> Diagram["Mermaid 和 PlantUML"]
  Rich --> Diagram
  Diagram --> SVG["预览与导出所用的图形"]
```

语法扩展集中到 `src/editor-extensions`。图表渲染和主题引用本地资源，使用源码的构建器需支持 Less 与 `?url`。宿主传入图片上传和链接处理行为。新增语法时用同一份样例核对预览、富文本往返与导出。
