import { createPrivateKey, createPublicKey } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

function localFile(name: string): string {
  return join(process.env.MOMO_SERVER_KEY_DIR || join(homedir(), '.momo-base'), name);
}

// Resolve credentials only when a caller requests TLS or a license operation.
const diffieHellman = {
  hasLocalPair(): boolean {
    return existsSync(localFile('server.key')) && existsSync(localFile('server.crt'));
  },
  get private_pkcs1(): string {
    const key = createPrivateKey(readFileSync(localFile('server.key')));
    return key.export({ type: 'pkcs1', format: 'pem' }).toString();
  },
  get public_pkcs8(): string {
    return createPublicKey(this.private_pkcs1).export({ type: 'spki', format: 'pem' }).toString();
  },
  get certificate(): string {
    return readFileSync(localFile('server.crt'), 'utf8');
  },
};

export default diffieHellman;
