# 文件编辑器

```mermaid
flowchart LR
  F["FileEditor"] --> A["IFileEditorAdapter"]
  A -->|readFileBuffer 或 readFile| T["解码并判断文本"]
  T -->|Markdown| M["MdEditor"]
  T -->|其他文本| C["CodeFileEditor"]
  T -->|二进制| B["BinaryFilePreview"]
  M -->|writeFile| A
  C -->|writeFile| A
  N["@momo/file-editor/node"] --> T
```

宿主负责路径授权与实际读写。扩展高亮语言时更新 `utils/code-editor-language.ts`，文本识别逻辑集中在 `utils/file-content.ts`。
