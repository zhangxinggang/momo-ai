import { ipcRenderer } from 'electron';

interface TitleBar {
  name: string;
  icon: string;
  color: string;
  foreground: string;
  menus: string[];
  autoHideMenuBar: boolean;
  mac: boolean;
}

ipcRenderer.on('window:titleBar', (_event, bar: TitleBar) => {
  const host = document.createElement('momo-title-bar');
  const shadow = host.attachShadow({ mode: 'open' });
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(`
    :host { all: initial; position: fixed; inset: 0 0 auto; z-index: 2147483647;
      height: var(--momo-titlebar-height); display: flex; align-items: center;
      gap: 8px; padding-inline: ${bar.mac ? 76 : 10}px 0; overflow: hidden;
      background: ${bar.color}; color: ${bar.foreground}; font: 13px system-ui;
      -webkit-app-region: drag; user-select: none; }
    img { width: 18px; height: 18px; }
    span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 40vw; }
    button { border: 0; background: transparent; color: inherit; font: inherit;
      padding: 0 8px; height: 100%; -webkit-app-region: no-drag; }
    button:hover, button:focus-visible { background: rgba(128,128,128,.3); }
    nav { display: flex; height: 100%; }
    nav[hidden] { display: none; }
  `);
  shadow.adoptedStyleSheets = [sheet];
  if (bar.icon) {
    const image = document.createElement('img');
    image.alt = '';
    image.src = bar.icon;
    shadow.append(image);
  }
  const title = document.createElement('span');
  title.textContent = bar.name;
  shadow.append(title);
  const menu = document.createElement('nav');
  menu.setAttribute('aria-label', '应用菜单');
  menu.hidden = bar.autoHideMenuBar;
  bar.menus.forEach((label, index) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.setAttribute('aria-haspopup', 'menu');
    button.onclick = () => {
      const { left, bottom } = button.getBoundingClientRect();
      ipcRenderer.send('window:openMenu', index, left, bottom);
    };
    menu.append(button);
  });
  shadow.append(menu);
  if (bar.autoHideMenuBar && bar.menus.length) {
    let altOnly = false;
    window.addEventListener(
      'keydown',
      (event) => {
        altOnly = event.key === 'Alt' && !event.ctrlKey && !event.shiftKey && !event.metaKey;
        if (event.key === 'Escape') menu.hidden = true;
      },
      true,
    );
    window.addEventListener(
      'keyup',
      (event) => {
        if (event.key === 'Alt' && altOnly) {
          menu.hidden = !menu.hidden;
          if (!menu.hidden) menu.querySelector('button')?.focus();
        }
        altOnly = false;
      },
      true,
    );
    window.addEventListener(
      'pointerdown',
      (event) => {
        if (!event.composedPath().includes(menu)) menu.hidden = true;
      },
      true,
    );
    window.addEventListener('blur', () => {
      altOnly = false;
      menu.hidden = true;
    });
  }
  document.documentElement.append(host);
});
