declare module '*.module.less' {
  const classes: { readonly [key: string]: string };
  export default classes;
}

declare module '*.less';

declare module '*.css';

/** MdPreview 样式入口 */
declare module '@momo/aichat/markdown-styles';
