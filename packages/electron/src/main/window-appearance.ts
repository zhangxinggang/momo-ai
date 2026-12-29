import {
  Menu,
  nativeImage,
  type BrowserWindow,
  type BrowserWindowConstructorOptions,
} from 'electron';
import { join } from 'node:path';
import { getPackagePath } from '../utils/path';

function attachTitleBar(win: BrowserWindow, options: BrowserWindowConstructorOptions): void {
  const { webContents } = win;
  if (!options.titleBarOverlay || !options.titleBarStyle || options.titleBarStyle === 'default')
    return;
  const overlay = typeof options.titleBarOverlay === 'object' ? options.titleBarOverlay : {};
  const session = webContents.session;
  const filePath = join(getPackagePath(), 'src/preload/title-bar.cjs');
  if (!session.getPreloadScripts().some((script) => script.filePath === filePath)) {
    session.registerPreloadScript({ type: 'frame', filePath });
  }
  const mac = process.platform === 'darwin';
  const menus = mac ? [] : (Menu.getApplicationMenu()?.items ?? []);
  const image =
    typeof options.icon === 'string' ? nativeImage.createFromPath(options.icon) : options.icon;
  const icon = image?.resize({ width: 32, height: 32 }).toDataURL() ?? '';
  webContents.ipc.on('window:openMenu', (event, index, x, y) => {
    if (
      event.senderFrame !== webContents.mainFrame ||
      !Number.isInteger(index) ||
      !Number.isFinite(x) ||
      !Number.isFinite(y)
    )
      return;
    const zoom = webContents.getZoomFactor();
    menus[index]?.submenu?.popup({ window: win, x: Math.round(x * zoom), y: Math.round(y * zoom) });
  });
  webContents.on('dom-ready', () => {
    void webContents
      .insertCSS(
        `
      :root { --momo-titlebar-height: env(titlebar-area-height, ${overlay.height ?? 32}px); }
      @media (display-mode: fullscreen) { :root { --momo-titlebar-height: 0px; } }
      html { box-sizing: border-box; padding-top: var(--momo-titlebar-height); }
    `,
      )
      .catch(console.error);
    webContents.send('window:titleBar', {
      name: win.getTitle(),
      icon,
      color: overlay.color ?? 'Canvas',
      foreground: overlay.symbolColor ?? 'CanvasText',
      menus: menus.map((item) => item.label),
      autoHideMenuBar: options.autoHideMenuBar === true,
      mac,
    });
  });
}

export function attachWindowAppearance(
  win: BrowserWindow,
  options: BrowserWindowConstructorOptions,
): void {
  let background: string | undefined;
  const { webContents } = win;
  if (options.title) {
    win.on('page-title-updated', (event) => event.preventDefault());
  }
  attachTitleBar(win, options);
  const applyBackground = async () => {
    if (background === undefined) return;
    await webContents.executeJavaScript(`
      for (const element of [document.documentElement, document.body]) {
        element?.style.setProperty('background-color', ${JSON.stringify(background)}, 'important');
      }
    `);
  };
  webContents.on('dom-ready', () => {
    void applyBackground().catch(console.error);
  });
  webContents.ipc.handle('window:setBackgroundColor', async (_event, color: unknown) => {
    if (typeof color !== 'string' || (color !== 'transparent' && !/^#[0-9a-f]{6}$/i.test(color)))
      throw new Error('背景色须为 #RRGGBB 或 transparent');
    if (color === 'transparent' && !options.transparent)
      throw new Error('请先设置 browserWindow.transparent 为 true 并重启应用');
    win.setBackgroundColor(color === 'transparent' ? '#00000000' : color);
    background = color;
    await applyBackground();
  });
}
