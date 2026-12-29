import fs from 'node:fs/promises';
import path from 'node:path';
import assert from 'node:assert/strict';
import { HarnessProcess } from '@momo/harness';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
const bundle = path.resolve(import.meta.dirname, '../dist');
const runtime = JSON.parse(await fs.readFile(path.join(bundle, 'runtime.json'), 'utf8'));
const home = path.resolve(import.meta.dirname, '../../../temp/harness-smoke-' + randomUUID());
await fs.mkdir(path.join(home, 'profiles/momo'), { recursive: true });
await fs.cp(path.join(bundle, 'profile'), path.join(home, 'profiles/momo'), { recursive: true });
const patchPath = path.join(home, 'profiles/momo/cordis.patch.yml');
await fs.writeFile(
  patchPath,
  (await fs.readFile(patchPath, 'utf8'))
    .replace(
      "'__MOMO_BRIDGE_PLUGIN__'",
      JSON.stringify(path.join(bundle, 'plugins/momo-host-bridge/index.mjs')),
    )
    .replace(
      "'__MOMO_CREDENTIAL_PLUGIN__'",
      JSON.stringify(path.join(bundle, 'plugins/momo-model-credentials/index.mjs')),
    ),
);
let requests = 0;
const server = createServer(async (req, res) => {
  let data = '';
  for await (const chunk of req) data += chunk;
  const request = JSON.parse(data);
  console.log(
    'MODEL_REQUEST',
    request.model,
    request.messages.length,
    (request.tools ?? []).map((t) => t.function.name).join(','),
  );
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, finish_reason = null) =>
    res.write(
      'data: ' +
        JSON.stringify({
          id: 'chatcmpl-test',
          object: 'chat.completion.chunk',
          model: request.model,
          choices: [{ index: 0, delta, finish_reason }],
        }) +
        '\n\n',
    );
  if (++requests === 1) {
    chunk({
      role: 'assistant',
      tool_calls: [
        {
          index: 0,
          id: 'call_sum',
          type: 'function',
          function: { name: 'smoke_sum', arguments: '{}' },
        },
      ],
    });
    chunk({}, 'tool_calls');
    res.end('data: [DONE]\n\n');
    return;
  }
  chunk({ role: 'assistant', content: 'Harness ' });
  chunk({ content: '真实执行成功' });
  chunk({}, 'stop');
  res.end('data: [DONE]\n\n');
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const child = new HarnessProcess(
  path.join(bundle, runtime.node),
  path.join(bundle, runtime.entry),
  {
    cwd: bundle,
    env: {
      DSH_HOME: home,
      MOMO_SESSION_ROOT: path.join(home, 'sessions'),
      MOMO_BRIDGE_PLUGIN: path.join(bundle, 'plugins/momo-host-bridge/index.mjs'),
      MOMO_CREDENTIAL_PLUGIN: path.join(bundle, 'plugins/momo-model-credentials/index.mjs'),
      MOMO_PLUGIN_ROOT: path.join(bundle, 'plugins'),
      MOMO_BUNDLE_ID: 'smoke',
      MOMO_CORE_VERSION: runtime.coreVersion,
    },
  },
);
const finished = Promise.withResolvers();
const calls = [],
  events = [];
child.hostRequest = async (method, params) => {
  calls.push([method, params.name]);
  return method === 'host.authorize' ? { allowed: true } : { sum: 5 };
};
child.on('event', (event) => {
  events.push(event);
  if (['run.completed', 'run.failed', 'run.cancelled'].includes(event.type))
    finished.resolve(event);
});
child.once('exit', () => finished.resolve({ type: 'unexpected exit' }));
const timer = setTimeout(() => finished.resolve({ type: 'timeout' }), 90000);
try {
  const descriptor = await child.describe();
  assert.equal(descriptor.coreVersion, runtime.coreVersion);
  assert.ok((await child.request('listAgents')).some((agent) => agent.id === 'momo-default'));
  const file = await child.request('prepareAttachment', {
    name: 'probe.txt',
    mimeType: 'text/plain',
    data: Buffer.from('original bytes').toString('base64'),
  });
  assert.equal(file.attachment.bytes, 14);
  await child.request('start', {
    runId: randomUUID(),
    sessionId: randomUUID(),
    agentId: 'default',
    modeId: 'ask',
    model: {
      apiProtocol: 'openai',
      apiUrl: 'http://127.0.0.1:' + port + '/v1',
      apiKey: 'fake-smoke-key',
      model: 'mock-model',
    },
    cwd: home,
    prompt: '你好',
    instructions: 'Answer briefly',
    tools: [
      {
        id: 'smoke.sum',
        name: 'smoke_sum',
        description: 'Return a test sum',
        inputSchema: { type: 'object', properties: {} },
        parallelSafe: true,
      },
    ],
    attachments: [],
  });
  const end = await finished.promise;
  assert.equal(end.type, 'run.completed', JSON.stringify(end));
  assert.deepEqual(calls, [
    ['host.authorize', 'smoke_sum'],
    ['host.tool', 'smoke_sum'],
  ]);
  assert.equal(requests, 2);
  const text = events
    .filter((event) => event.type === 'assistant.delta')
    .map((event) => event.payload.text)
    .join('');
  assert.equal(text, 'Harness 真实执行成功');
  assert.equal(events.findLast((event) => event.type === 'assistant.commit').payload.content, text);
  console.log('SMOKE_PASSED', runtime.bundleId);
} finally {
  clearTimeout(timer);
  await child.dispose();
  server.close();
  await fs.rm(home, { recursive: true, force: true, maxRetries: 3 });
}
