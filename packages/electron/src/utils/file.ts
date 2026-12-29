import fs from 'fs';
import path from 'path';
import { getServerConfig } from './config';
import { SYSTEM_API_PREFIX } from './constant';
import { isWin } from './env';
import { getStaticPath } from './path';

function getFolderAllFiles(dirPath: string, arrayOfFiles: string[]) {
  let files = fs.readdirSync(dirPath);
  arrayOfFiles = arrayOfFiles || [];
  files.forEach(function (file) {
    if (fs.statSync(dirPath + '/' + file).isDirectory()) {
      arrayOfFiles = getFolderAllFiles(dirPath + '/' + file, arrayOfFiles);
    } else {
      arrayOfFiles.push(path.join(__dirname, dirPath, '/', file));
    }
  });
  return arrayOfFiles;
}

/**
 * 解析应用静态资源目录下的图标路径（存在则返回，否则尝试备用名）
 */
function getSystemLogo(): string | undefined {
  const staticDir = getStaticPath();
  const names = isWin ? ['favicon.ico', 'favicon.png', 'logo.png'] : ['favicon.png', 'logo.png'];
  for (const name of names) {
    const icon = path.join(staticDir, name);
    if (fs.existsSync(icon)) return icon;
  }
  try {
    const momoServerPath = require.resolve('@momo/server');
    const momoServerIcon = path.join(momoServerPath, '../assets/favIcon.png');
    if (fs.existsSync(momoServerIcon)) {
      return momoServerIcon;
    }
  } catch {
    // Consumer apps bundle @momo/server and provide their own static icon.
  }
}

const getUploadUrl = () =>
  `http://localhost:${getServerConfig().httpPort}/${SYSTEM_API_PREFIX}/upload`;

export { getFolderAllFiles, getSystemLogo, getUploadUrl };
