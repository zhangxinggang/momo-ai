## 运行报错

```
throw new Error('Electron failed to install correctly, please delete node_modules/electron and try installing again');
```

参考：https://github.com/pangxieju/electron-fix

```
npm install electron-fix -g
electron-fix start
```

## sqllite使用nativeBinding

```
参考：https://juejin.cn/post/7424425429699198991
Electron npm：39.8.2  对应Electron 140版本
下载
better-sqlite3-v12.4.4-electron-v140-win32-x64.tar.gz
```

## markdown

https://github.com/md-reader/markdown-it-mermaid/blob/master/package.json

## 设计思路

- static 为 静态文件放置的地方
- server 为 后端node文件执行的脚本
- appConf 为项目配置文件

打包后，static，server，appConf都在项目的根目录

## 授权与窗口外观

Windows 窗口和托盘启动时优先使用 `static/favicon.ico`，其次依次查找 `static/favicon.png` 和 `static/logo.png`。macOS 和 Linux 使用 PNG。

生成授权码时，设备标识和应用名称均可留空。填写设备标识会绑定设备，填写应用名称须与目标应用的 `appConf.cjs` 中的 `appName` 一致。所有授权码均校验开始与结束时间。

在 `appConf.cjs` 的 `browserWindow` 中填写 Electron 原生窗口参数。

```js
browserWindow: {
  width: 1200,
  autoHideMenuBar: false,
  titleBarStyle: 'hidden',
  titleBarOverlay: { color: '#253048', symbolColor: '#ffffff', height: 32 },
  transparent: true,
  backgroundColor: '#00000000',
}
```

覆盖式标题栏中显示窗口图标和标题，标题默认取 `appName`。Windows 和 Linux 上，`autoHideMenuBar: false` 常显菜单，设为 `true` 后可单按 Alt 切换菜单。macOS 使用系统菜单。使用标准系统标题栏时，设置 `titleBarStyle: 'default'` 和 `titleBarOverlay: false`。

窗口透明需要在创建时设置 `transparent: true`。窗口底色由 `backgroundColor` 指定，页面元素仍可设置自己的背景。渲染页可调用以下接口动态更新背景，刷新或跳转页面后继续生效，重启后使用配置值。

```js
await window.electronAPI.invoke('window:setBackgroundColor', '#243044');
```
