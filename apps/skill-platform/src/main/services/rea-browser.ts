import { session, webContents, type WebContents } from 'electron';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { HostTool } from '../agent-runtime/tools/broker';
import { getProjectRoot, getSkillSessionWorkspaceDir } from '../runtime-paths';

export function boundBrowserTool(
  owner: WebContents,
  binding: { guestId: number; url: string },
  sessionId: string,
): HostTool {
  const guest = webContents.fromId(binding.guestId);
  if (
    !guest ||
    guest.getType() !== 'webview' ||
    guest.hostWebContents !== owner ||
    guest.session !== session.fromPartition('persist:momo-chat-browser') ||
    !/^https?:\/\//i.test(binding.url)
  )
    throw new Error('所选页面不属于右侧浏览器');
  const expected = new URL(binding.url).href;
  return {
    id: 'browser.capture',
    name: 'browser_capture',
    title: '采集右侧页面',
    description: '使用 REA 采集本轮已绑定的右侧浏览器页面，返回当前会话内的证据文件位置。',
    revision: '1',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    effects: ['read'],
    timeoutMs: 60000,
    parallelSafe: false,
    idempotent: false,
    async execute(_args, { signal }) {
      if (guest.isDestroyed() || new URL(guest.getURL()).href !== expected)
        throw new Error('目标页已关闭或发生跳转，请重新选择页面继续');
      if (guest.debugger.isAttached()) throw new Error('目标页正在采集或调试，请稍后重试');
      const library = path.join(getProjectRoot(), 'default/browser/rea-observer.cjs');
      const observer = createRequire(library)(library);
      guest.debugger.attach('1.3');
      let attached = true;
      const detach = () => {
        if (!attached) return;
        attached = false;
        if (!guest.isDestroyed() && guest.debugger.isAttached()) guest.debugger.detach();
      };
      signal.addEventListener('abort', detach, { once: true });
      try {
        signal.throwIfAborted();
        const context = {
          operation: 'inspect_web_page',
          sessionId: 'guest',
          signal,
          input: {
            allowed_origins: [new URL(expected).origin],
            include_accessibility_text: true,
            include_script_sources: true,
            observation_ms: 1000,
          },
          discovery: {
            version: { product: 'Chrome/' + process.versions.chrome, protocol_version: '1.3' },
          },
          target: { id: String(guest.id), type: 'page', title: guest.getTitle(), attached: true },
          connection: {
            send: async (
              method: string,
              params: Record<string, unknown>,
              _session: string,
              requestSignal?: AbortSignal,
            ) => {
              signal.throwIfAborted();
              requestSignal?.throwIfAborted();
              if (method === 'Target.getTargets') return { targetInfos: [] };
              return guest.debugger.sendCommand(method, params);
            },
            onEvent: (listener: (event: unknown) => void) => {
              const emit = (_event: Electron.Event, method: string, params: unknown) =>
                listener({ sessionId: 'guest', method, params });
              guest.debugger.on('message', emit);
              return () => {
                if (!guest.isDestroyed()) guest.debugger.removeListener('message', emit);
              };
            },
          },
        };
        const { inspection } = await observer.capturePage(context);
        const screenshot = await observer.captureCdpScreenshot({
          ...context,
          operation: 'capture_web_screenshot',
        });
        signal.throwIfAborted();
        if (guest.getURL() !== expected) throw new Error('页面已跳转，请重新采集');
        const out = await fs.mkdtemp(
          path.join(getSkillSessionWorkspaceDir(sessionId), 'rea-evidence-'),
        );
        const summary = {
          url: expected,
          title: context.target.title,
          completeness: inspection.completeness,
          accessibility: inspection.accessibility.nodes
            .filter((n: { ignored: boolean; name?: string }) => !n.ignored && n.name)
            .slice(0, 300)
            .map((n: { role: string; name: string }) => ({ role: n.role, name: n.name })),
          scripts: inspection.scripts.items.map((s: { url: string }) => s.url),
          limitations: inspection.limitations,
        };
        await Promise.all([
          fs.writeFile(
            path.join(out, 'page.json'),
            JSON.stringify({ normalized_result: inspection }),
          ),
          fs.writeFile(
            path.join(out, 'manifest.json'),
            JSON.stringify(
              {
                url: expected,
                observedUrl: inspection.target.url,
                reaVersion: '6.8.0',
                capturedAt: new Date().toISOString(),
                operations: {
                  page: {
                    status: 'captured',
                    file: 'page.json',
                    completeness: inspection.completeness?.status,
                  },
                  screenshot: {
                    status: 'captured',
                    file: 'screenshot.json',
                    image: 'screenshot.png',
                  },
                },
                limitations: inspection.limitations || [],
              },
              null,
              2,
            ),
          ),
          fs.writeFile(
            path.join(out, 'screenshot.json'),
            JSON.stringify({ normalized_result: screenshot }),
          ),
          fs.writeFile(path.join(out, 'page-summary.json'), JSON.stringify(summary)),
          fs.writeFile(
            path.join(out, 'screenshot.png'),
            Buffer.from(screenshot.artifact.data_base64, 'base64'),
          ),
        ]);
        return {
          directory: out,
          summary: 'page-summary.json',
          page: 'page.json',
          screenshot: 'screenshot.png',
          url: expected,
        };
      } finally {
        signal.removeEventListener('abort', detach);
        detach();
      }
    },
  };
}
