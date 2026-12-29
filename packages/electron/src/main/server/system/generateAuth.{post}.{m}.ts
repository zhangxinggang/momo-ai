import type security from '@momo/server/services/http-server/security';

const { DiffieHellman } = global.NKRequire<typeof security>('NKH', 'security')!;

const HALF_YEAR_MS = 0.5 * 365 * 24 * 60 * 60 * 1000;

module.exports = function (sender) {
  const { machineId, appName, startTime, endTime } = sender.request.body;
  if ([machineId, appName].some((value) => value != null && typeof value !== 'string')) {
    sender.error({ message: '设备标识和应用名称必须是字符串' });
    return;
  }
  const name = appName?.trim();
  if (name && name !== global.NKGlobal.config.electronAppName) {
    sender.error({ message: '应用名称与配置不匹配' });
    return;
  }
  const sTime = startTime != null ? Number(startTime) : Date.now();
  const eTime = endTime != null ? Number(endTime) : sTime + HALF_YEAR_MS;
  if (!Number.isFinite(sTime) || !Number.isFinite(eTime) || sTime >= eTime) {
    sender.error({ message: '授权时间段无效' });
    return;
  }
  const str = DiffieHellman.encrypt(
    JSON.stringify({
      machineId: machineId?.trim() || undefined,
      appName: name || undefined,
      startTime: sTime,
      endTime: eTime,
    }),
  );
  sender.success({ code: 200, data: str });
};

export {};
