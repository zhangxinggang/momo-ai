import { machineIdSync } from 'node-machine-id';

interface LicenseClaims {
  machineId?: string;
  appName?: string;
  startTime: number;
  endTime: number;
}

export function checkLicenseClaims(claims: LicenseClaims, configuredName?: string): void {
  const { startTime, endTime, machineId, appName } = claims;
  const now = Date.now();
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime >= endTime) {
    throw new Error('授权时间段无效');
  }
  if (now < startTime || now > endTime) {
    throw new Error('当前时间不在授权时间段内');
  }
  if (appName !== undefined && appName !== configuredName) {
    throw new Error('授权与当前应用不匹配');
  }
  if (machineId !== undefined && machineId !== machineIdSync(true)) {
    throw new Error('授权与当前设备不匹配');
  }
}
