import services from '@momo/server';
import { mergeDeep } from '@momo/utils';

import { getAppConfig } from '../../utils/config';

const startServer = async (pcf: Record<string, any> = {}) => {
  import('./config').then((data) => {
    const config = data.default || data;
    mergeDeep(config, pcf);
    services({ ...config, electronAppName: getAppConfig().appName });
  });
};

export default startServer;
