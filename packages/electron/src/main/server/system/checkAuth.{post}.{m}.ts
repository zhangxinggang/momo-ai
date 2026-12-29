import type security from '@momo/server/services/http-server/security';

const { DiffieHellman } = global.NKRequire<typeof security>('NKH', 'security')!;
const { checkLicenseClaims } = require('./license-claims.cjs');

module.exports = async function (sender) {
  const { authCode } = sender.request.body;
  const trimmed = typeof authCode === 'string' ? authCode.trim() : '';
  if (!trimmed) {
    sender.error({ message: 'authCode is required' });
    return;
  }
  try {
    const result = await DiffieHellman.decrypt(trimmed);
    checkLicenseClaims(JSON.parse(result), global.NKGlobal.config.electronAppName);
    sender.success({ code: 200, message: '授权成功' });
  } catch (err) {
    const message = err instanceof Error ? err.message : '授权失败';
    sender.error({ message });
  }
};

export {};
