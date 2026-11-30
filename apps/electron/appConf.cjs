module.exports = {
  appName: 'electron',
  loadUrl: '',
  // 打开 DevTools 时 Electron 会暂停窗口透明效果，可用 F12 手动切换
  openDevTools: false,
  closeConfirm: true,
  onlineConfUrl: '',
  databaseName: 'database.sql',
  browserWindow: {
    width: 1200,
    autoHideMenuBar: false,
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#253048', symbolColor: '#ffffff', height: 32 },
    // transparent: true,
    // backgroundColor: '#00000000',
  },
  server: {
    httpPort: 8081,
    httpsPort: 8080,
    filePreviewBaseUrl: 'https://demo.file-viewer.app',
    upload: {
      maxFileSize: 1000 * 1024 * 1024,
    },
    autoRunDirs: [],
    proxyRoutes: {
      '/NKWeather': {
        target: 'http://wthrcdn.etouch.cn/weather_mini',
        pathRewrite: {
          '^/NKWeather': '',
        },
        changeOrigin: true,
        secure: false,
        auth: false,
      },
    },
  },
};
