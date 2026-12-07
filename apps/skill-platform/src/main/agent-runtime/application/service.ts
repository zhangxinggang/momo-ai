import { getBuiltinSkillPrompt } from '@/main/services/builtin-skills';
import { normalizeAgentAppIds } from '@/types/constants/agent-app-profile';
import type {
  RunEvent,
  RunInteraction,
  RunResponse,
  RuntimeBundleManifest,
  RuntimeTurnInput,
  ToolDescriptor,
} from '@momo/agent-contracts';
import { isFileQuestion, validateTurn } from '@momo/agent-contracts';
import { HarnessProcess } from '@momo/harness-adapter';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getNotesDir, getSkillSessionWorkspaceDir } from '../../runtime-paths';
import {
  listAgentAppSlash,
  prepareAgentAppSubmit,
  resolveAgentAppContext,
} from '../../services/agent-app';
import { chatCompletion } from '../../services/ai/client';
import type { CustomToolWorkspaceService } from '../../services/custom-tool/workspace';
import { knowledgeWorkerClient } from '../../services/knowledge-v2/worker-client';
import { getMcpHub } from '../../services/mcp/hub';
import { ArtifactStore } from '../attachments/artifact-store';
import { AgentSourceStore } from '../attachments/source-store';
import { AgentStore } from '../persistence/store';
import { RuntimeBundles, safeExistingPath } from '../supervisor/bundles';
import { probeRuntime } from '../supervisor/probe';
import { ToolBroker, type BrokerContext, type HostTool } from '../tools/broker';
import { WorkspaceFileChanges } from '../tools/file-changes';
import { uploadedFileTools, type UploadedFile } from '../tools/uploaded-files';
import { createWebFetchTool } from '../tools/webpage';
import { writeWorkspaceFile } from '../tools/workspace-files';

import { ResourceDrafts } from './resource-drafts';
import { draftSchema } from './draft-schema';
import type { DAgentAppSlashItem } from '@/types/modules';
interface UsedSkill {
  name: string;
  resourceId: string;
  preference: string;
  base?: Awaited<ReturnType<ResourceDrafts['capture']>>;
  unavailable?: string;
}
type UsedSkills = Map<string, UsedSkill>;
interface ActiveRun {
  input: RuntimeTurnInput;
  runtime: HarnessProcess;
  controller: AbortController;
  broker: ToolBroker;
  tools: HostTool[];
  interactions: Map<string, { resolve: (answer: any) => void; request: any }>;
  requests: Map<string, RunInteraction>;
  responses: Map<string, Promise<void>>;
  uploadedFiles: UploadedFile[];
}
export class ChatApplicationService {
  readonly drafts: ResourceDrafts;
  readonly sources: AgentSourceStore;
  readonly artifacts: ArtifactStore;
  readonly fileChanges: WorkspaceFileChanges;
  private closing = false;
  private liveProcesses = new Set<HarnessProcess>();
  private runtimes = new Map<string, HarnessProcess>();
  private launches = new Map<string, Promise<HarnessProcess>>();
  private starting = new Set<string>();
  private pendingStarts = new Map<string, { key: string; promise: Promise<{ runId: string }> }>();
  private cancellations = new Map<string, Promise<void>>();
  private cancelled = new Set<string>();
  private active = new Map<string, ActiveRun>();
  private hostCalls = new Map<string, AbortController>();
  onEvent?: (event: RunEvent) => void;
  constructor(
    readonly store: AgentStore,
    readonly bundles: RuntimeBundles,
    private root: string,
    private customTools?: CustomToolWorkspaceService,
    private dataRoot = root,
  ) {
    this.drafts = new ResourceDrafts(store, customTools);
    this.sources = new AgentSourceStore(
      store,
      path.join(dataRoot, 'blobs'),
      path.join(root, 'blobs'),
    );
    this.artifacts = new ArtifactStore(
      store,
      path.join(dataRoot, 'artifacts'),
      path.join(root, 'artifacts'),
    );
    this.fileChanges = new WorkspaceFileChanges(store, (runId, changes) => {
      if (store.run(runId)) this.onEvent?.(store.append(runId, 'workspace.changed', { changes }));
    });
  }
  async refreshCustomTools() {
    const plugins = this.customTools?.pluginTools() ?? [];
    for (const [runId, active] of this.active) {
      active.tools = [...active.tools.filter((tool) => !tool.id.startsWith('custom.')), ...plugins];
      active.broker.register(runId, active.tools);
    }
    const processes = new Set([
      ...this.liveProcesses,
      ...[...this.active.values()].map((run) => run.runtime),
    ]);
    await Promise.all(
      [...processes].map(async (runtime) => {
        try {
          await runtime.request('updateCustomTools', {
            tools: plugins.map(({ execute, ...tool }) => tool),
          });
        } catch (error) {
          // Never leave a stale catalog callable after a failed hot reload.
          await runtime.dispose();
          throw error;
        }
      }),
    );
  }
  private emit(runId: string, type: any, payload: Record<string, unknown>) {
    const row = this.store.run(runId);
    if (!row || ['completed', 'failed', 'cancelled', 'interrupted'].includes(row.status)) return;
    const activeRun = this.active.get(runId);
    if (type === 'interaction.requested')
      activeRun?.requests.set(String(payload.requestId), payload as unknown as RunInteraction);
    if (type === 'interaction.resolved') {
      if (
        activeRun?.requests.get(String(payload.requestId))?.kind === 'approval' &&
        activeRun.input.permissionMode === 'danger-full-access'
      )
        payload = { ...payload, permissionMode: 'danger-full-access' };
      activeRun?.requests.delete(String(payload.requestId));
    }
    if (type === 'tool.started' || type === 'tool.completed' || type === 'tool.failed') {
      payload = { ...payload, scope: payload.ownerSkillId ? 'skill' : 'standalone' };
    }
    const event = this.store.append(runId, type, payload);
    this.onEvent?.(event);
    if (['run.completed', 'run.failed', 'run.cancelled'].includes(type)) {
      this.store.status(runId, type.slice(4));
      const active = this.active.get(runId);
      if (active) {
        active.controller.abort(new Error('Run settled'));
        active.broker.forget(runId);
        this.active.delete(runId);
      }
    }
    return event;
  }
  private async launch(
    root: string,
    manifest: RuntimeBundleManifest,
    namespace = manifest.bundleId,
  ) {
    const home = path.join(this.dataRoot, 'homes', namespace);
    const legacyHome = path.join(this.root, 'homes', namespace);
    if (
      home !== legacyHome &&
      !(await fs.stat(home).catch(() => null)) &&
      (await fs.stat(legacyHome).catch(() => null))
    ) {
      await fs.cp(legacyHome, home, { recursive: true, force: false });
    }
    const profile = path.join(home, 'profiles', 'momo');
    await fs.mkdir(profile, { recursive: true });
    await fs.cp(path.join(root, 'profile'), profile, { recursive: true });
    const patchPath = path.join(profile, 'cordis.patch.yml');
    const patch = (await fs.readFile(patchPath, 'utf8'))
      .replace(
        "'__MOMO_BRIDGE_PLUGIN__'",
        JSON.stringify(path.join(root, 'plugins/momo-host-bridge/index.mjs')),
      )
      .replace(
        "'__MOMO_CREDENTIAL_PLUGIN__'",
        JSON.stringify(path.join(root, 'plugins/momo-model-credentials/index.mjs')),
      );
    await fs.writeFile(patchPath, patch);
    if (this.closing) throw new Error('Harness 服务正在关闭');
    const runtime = new HarnessProcess(
      path.join(root, manifest.node),
      path.join(root, manifest.entry),
      {
        cwd: root,
        env: {
          DSH_HOME: home,
          MOMO_SESSION_ROOT: path.join(home, 'sessions'),
          MOMO_BRIDGE_PLUGIN: path.join(root, 'plugins/momo-host-bridge/index.mjs'),
          MOMO_CREDENTIAL_PLUGIN: path.join(root, 'plugins/momo-model-credentials/index.mjs'),
          MOMO_PLUGIN_ROOT: path.join(root, 'plugins'),
          MOMO_BUNDLE_ID: manifest.bundleId,
          MOMO_CORE_VERSION: manifest.coreVersion,
        },
      },
    );
    this.liveProcesses.add(runtime);
    runtime.on('event', (frame) => {
      if (!frame || !this.active.has(frame.runId)) return;
      const active = this.active.get(frame.runId)!;
      if (frame.type === 'runtime.event' && frame.payload?.nativeType === 'plan/mode')
        active.input.modeId = frame.payload.data.active ? 'plan' : 'ask';
      // Native approvals and host approvals share the user's current permission setting.
      const automaticApproval =
        frame.type === 'interaction.requested' &&
        frame.payload?.kind === 'approval' &&
        active.input.permissionMode === 'danger-full-access' &&
        active.input.modeId !== 'plan';
      this.emit(frame.runId, frame.type, {
        ...frame.payload,
        ...(automaticApproval ? { automaticApproval: true } : {}),
      });
      if (automaticApproval)
        void this.respond({
          runId: frame.runId,
          requestId: frame.payload.requestId,
          decision: 'allowed-once',
        }).catch((error) =>
          this.store.audit(frame.runId, 'approval.resume.failed', { message: error.message }),
        );
    });
    runtime.on('host.cancel', (requestId) =>
      this.hostCalls.get(requestId)?.abort(new Error('Cancelled by Harness')),
    );
    runtime.hostRequest = async (method, params, requestId) => {
      const active = this.active.get(params.runId);
      if (!active) throw new Error('UNKNOWN_RUN');
      const controller = new AbortController();
      this.hostCalls.set(requestId, controller);
      const signal = AbortSignal.any([active.controller.signal, controller.signal]);
      const context = this.brokerContext(params.runId, active, signal);
      try {
        if (method === 'host.authorize')
          return await active.broker.authorize(params.name, params.args, params.callId, context);
        if (method === 'host.tool')
          return await active.broker.execute(params.name, params.args, params.callId, context);
        throw new Error('UNKNOWN_HOST_METHOD');
      } finally {
        this.hostCalls.delete(requestId);
      }
    };
    runtime.on('exit', () => {
      this.liveProcesses.delete(runtime);
      if (this.runtimes.get(namespace) === runtime) this.runtimes.delete(namespace);
      for (const [runId, active] of this.active)
        if (active.runtime === runtime)
          this.emit(runId, 'run.failed', {
            message: 'Harness 进程已退出，本轮部分输出尚未确认',
            interrupted: true,
          });
    });
    try {
      await runtime.describe();
      return runtime;
    } catch (error) {
      await runtime.dispose();
      this.liveProcesses.delete(runtime);
      throw error;
    }
  }
  private async runtime(bundleId?: string) {
    if (this.closing) throw new Error('Harness 服务正在关闭');
    const bundle = await this.bundles.get(bundleId);
    if (this.closing) throw new Error('Harness 服务正在关闭');
    const namespace = bundle.sessionNamespace ?? bundle.manifest.bundleId;
    let runtime = this.runtimes.get(namespace);
    if (!runtime) {
      let pending = this.launches.get(namespace);
      if (!pending) {
        pending = this.launch(bundle.root, bundle.manifest, namespace)
          .then(async (value) => {
            if (this.closing) {
              await value.dispose();
              throw new Error('Harness 服务正在关闭');
            }
            this.runtimes.set(namespace, value);
            return value;
          })
          .finally(() => this.launches.delete(namespace));
        this.launches.set(namespace, pending);
      }
      runtime = await pending;
    }
    return { ...bundle, runtime };
  }
  async prepareNativeAttachment(ref: any, bundleId?: string, asFile = false) {
    const bundle = await this.runtime(bundleId);
    const [source] = await this.sources.load([ref]);
    const key =
      'native-source:' +
      (bundle.sessionNamespace ?? bundle.manifest.bundleId) +
      ':' +
      source.sourceId +
      ':' +
      source.revision +
      (asFile ? ':file' : '');
    const existing = this.store.get(key);
    if (existing) return JSON.parse(existing);
    const attachment = await bundle.runtime.request('prepareAttachment', {
      name: source.name,
      mimeType: source.mimeType,
      asFile,
      data:
        source.encoding === 'base64'
          ? source.content
          : Buffer.from(source.content).toString('base64'),
    });
    this.store.set(key, JSON.stringify(attachment));
    return attachment;
  }
  async describe() {
    return (await this.runtime()).runtime.describe();
  }
  async listAgents(sessionId?: string) {
    return (
      await this.runtime(sessionId ? this.store.session(sessionId)?.bundle_id : undefined)
    ).runtime.request('listAgents');
  }
  async probe(root: string, manifest: RuntimeBundleManifest) {
    const namespace = 'probe-' + randomUUID();
    return probeRuntime(() => this.launch(root, manifest, namespace));
  }

  private brokerContext(
    runId: string,
    active: ActiveRun,
    signal = active.controller.signal,
  ): BrokerContext {
    return {
      runId,
      projectId: active.input.projectId,
      modeId: active.input.modeId,
      roots: active.input.folderPaths,
      signal,
      getPermissionMode: () => active.input.permissionMode ?? 'danger-full-access',
      emit: (type, payload) => this.emit(runId, type, payload),
      askApproval: (request) =>
        new Promise((resolve, reject) => {
          const requestId = randomUUID();
          const abort = () => {
            active.interactions.delete(requestId);
            reject(signal.reason);
          };
          if (signal.aborted) {
            reject(signal.reason);
            return;
          }
          signal.addEventListener('abort', abort, { once: true });
          active.interactions.set(requestId, {
            request,
            resolve: (answer) => {
              signal.removeEventListener('abort', abort);
              resolve(answer);
            },
          });
          this.emit(runId, 'interaction.requested', { ...request, kind: 'approval', requestId });
        }),
    };
  }
  generateWithModel(modelId: string, instruction: string, input: string, signal: AbortSignal) {
    if (
      typeof instruction !== 'string' ||
      !instruction.trim() ||
      instruction.length > 100000 ||
      typeof input !== 'string' ||
      !input.trim() ||
      input.length > 100000
    )
      throw new Error('模型任务输入为空或过长');
    const model = this.settings().find((item: any) => item.id === modelId && item.type === 'chat');
    if (!model) throw new Error('对话模型不可用');
    return chatCompletion(
      model,
      [
        { role: 'system', content: instruction },
        { role: 'user', content: input },
      ],
      { signal },
    );
  }
  private settings() {
    const rows = this.store.db
      .prepare("SELECT value FROM settings WHERE key='aiModels'")
      .get() as any;
    return rows ? JSON.parse(rows.value) : [];
  }
  async start(input: RuntimeTurnInput, browser?: HostTool) {
    validateTurn(input);
    const pending = this.pendingStarts.get(input.sessionId);
    if (pending) {
      if (pending.key === input.idempotencyKey) return pending.promise;
      if (!this.cancelled.has(pending.key)) throw new Error('当前会话正在启动，请稍候');
      await pending.promise.catch(() => {});
      return this.start(input, browser);
    }
    const stopping = [...this.active.entries()].find(
      ([, run]) => run.input.sessionId === input.sessionId && run.controller.signal.aborted,
    );
    if (stopping) {
      await this.cancel(stopping[0]);
    }
    this.starting.add(input.sessionId);
    const promise = this.startPrepared(input, browser);
    this.pendingStarts.set(input.sessionId, { key: input.idempotencyKey, promise });
    try {
      return await promise;
    } finally {
      this.pendingStarts.delete(input.sessionId);
      this.starting.delete(input.sessionId);
      this.cancelled.delete(input.idempotencyKey);
    }
  }
  async controlGoal(sessionId: string, action: 'pause' | 'clear') {
    if (!['pause', 'clear'].includes(action)) throw new Error('INVALID_GOAL_ACTION');
    const session = this.store.session(sessionId);
    if (!session) throw new Error('UNKNOWN_SESSION');
    const active = [...this.active.values()].find((run) => run.input.sessionId === sessionId);
    if (!active) throw new Error('目标当前未在运行，请重新打开目标面板');
    await active.runtime.request('controlGoal', { sessionId: session.native_id, action });
  }
  async exportSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 200)
      throw new Error('INVALID_SESSION');
    const runs = this.store.db
      .prepare('SELECT * FROM agent_runs WHERE session_id=? ORDER BY created_at')
      .all(sessionId) as any[];
    return {
      binding: this.store.session(sessionId),
      runs: runs.map((run) => ({
        ...run,
        input: JSON.parse(run.input),
        events: this.store.events(run.id),
        contexts: (
          this.store.db
            .prepare('SELECT manifest FROM agent_contexts WHERE run_id=?')
            .all(run.id) as any[]
        ).map((row) => JSON.parse(row.manifest)),
        audit: (
          this.store.db
            .prepare(
              'SELECT kind,payload,created_at FROM agent_audit WHERE run_id=? ORDER BY created_at',
            )
            .all(run.id) as any[]
        ).map((row) => ({ ...row, payload: JSON.parse(row.payload) })),
      })),
    };
  }
  clearSession(sessionId: string) {
    if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId.length > 200)
      throw new Error('INVALID_SESSION');
    if (
      this.starting.has(sessionId) ||
      [...this.active.values()].some((run) => run.input.sessionId === sessionId)
    )
      throw new Error('当前会话正在生成，请先停止生成后再清除上下文');
    this.store.clearSession(sessionId);
  }
  async setPermission(sessionId: string, mode: string) {
    if (
      typeof sessionId !== 'string' ||
      !sessionId ||
      sessionId.length > 200 ||
      !['read-only', 'workspace-write', 'danger-full-access'].includes(mode)
    )
      throw new Error('INVALID_PERMISSION');
    this.store.set('permission:' + sessionId, mode);
    for (const [runId, active] of this.active)
      if (active.input.sessionId === sessionId) {
        active.input.permissionMode = mode as RuntimeTurnInput['permissionMode'];
        this.store.audit(runId, 'permission.changed', { mode });
        if (mode === 'danger-full-access' && active.input.modeId !== 'plan')
          await Promise.all(
            [...active.requests.values()]
              .filter((request) => request.kind === 'approval')
              .map((request) =>
                this.respond({ runId, requestId: request.requestId, decision: 'allowed-once' }),
              ),
          );
      }
  }
  private async startPrepared(input: RuntimeTurnInput, browser?: HostTool) {
    validateTurn(input);
    await this.drafts.ready;
    const previous = this.store.byKey(input.idempotencyKey);
    if (previous) {
      if (previous.session_id !== input.sessionId || previous.project_id !== input.projectId)
        throw new Error('IDEMPOTENCY_CONFLICT');
      return { runId: previous.id };
    }
    if ([...this.active.values()].some((r) => r.input.sessionId === input.sessionId))
      throw new Error('当前会话正在执行');
    input.permissionMode =
      input.permissionMode ??
      (this.store.get('permission:' + input.sessionId) as RuntimeTurnInput['permissionMode']) ??
      'danger-full-access';
    this.store.set('permission:' + input.sessionId, input.permissionMode);
    let session = this.store.session(input.sessionId);
    if (session && session.project_id !== input.projectId)
      throw new Error('SESSION_PROJECT_MISMATCH');
    const model = this.settings().find(
      (m: any) => m.id === input.modelProfileId && m.type === 'chat',
    );
    if (!model) throw new Error('请先在设置中配置 AI 对话模型');
    const bundle = await this.runtime(session?.bundle_id);
    const agents = await bundle.runtime.request<any[]>('listAgents');
    if (!agents.some((a) => a.id === input.agentId)) throw new Error('所选 Harness 智能体已不可用');
    const rawRoots = [...new Set(input.folderPaths)];
    input.folderPaths = await Promise.all(rawRoots.map((root) => fs.realpath(root)));
    // Project roots are registered by the host configuration IPC, never by a model tool argument.
    const project = JSON.parse(this.store.get('project:' + input.projectId) ?? 'null');
    if (!project || JSON.stringify(project.folderPaths) !== JSON.stringify(input.folderPaths))
      throw new Error('项目目录已改变，请重新选择项目');
    const prepared = await prepareAgentAppSubmit({
      agentAppIds: normalizeAgentAppIds(input.resourceAgentAppIds ?? input.resourceAgentAppId),
      folderPaths: input.folderPaths,
      content: input.apiInput ?? (input.displayInput || input.rawIntent),
      displayContent: input.displayInput,
      invocations: input.invocations as any,
    });
    if (prepared.action === 'deny') throw new Error(prepared.reason ?? '业务资源检查拒绝发送');
    let prompt = prepared.content ?? input.apiInput ?? input.rawIntent;
    prompt = prompt.replace(/@\[note:([^\]|]+)(?:\|[^\]]+)?\]/g, (_, name) => {
      if (!String(name).startsWith('workspace:')) return '@笔记:' + name;
      const separator = String(name).indexOf('::', 'workspace:'.length);
      if (separator < 0) return '@工作区文件';
      try {
        return '@工作区文件:' + decodeURIComponent(String(name).slice(separator + 2));
      } catch {
        return '@工作区文件';
      }
    });
    const noteRefs = [...input.displayInput.matchAll(/@\[note:([^\]|]+)(?:\|[^\]]+)?\]/g)].map(
      (m) => ({ path: m[1] }),
    );
    const notes: Array<{ id: string; revision: string; text: string; label: string }> = [];
    for (const ref of noteRefs) {
      let referencePath: string;
      let referenceId = ref.path;
      let label = '笔记';
      if (ref.path.startsWith('workspace:')) {
        const separator = ref.path.indexOf('::', 'workspace:'.length);
        if (separator < 0) throw new Error('工作区文件引用格式无效');
        const requestedRoot = await fs.realpath(
          decodeURIComponent(ref.path.slice('workspace:'.length, separator)),
        );
        if (!input.folderPaths.includes(requestedRoot)) {
          throw new Error('工作区文件引用不属于当前项目');
        }
        const relativePath = decodeURIComponent(ref.path.slice(separator + 2));
        referencePath = await safeExistingPath(requestedRoot, relativePath);
        referenceId = relativePath.replace(/\\/g, '/');
        label = '工作区文件';
      } else {
        referencePath = await safeExistingPath(getNotesDir(), ref.path);
      }
      const text = (await fs.readFile(referencePath, 'utf8')).slice(0, 12000);
      notes.push({
        id: referenceId,
        revision: createHash('sha256').update(text).digest('hex'),
        text,
        label,
      });
    }
    if (notes.length)
      prompt +=
        '\n\n' +
        getBuiltinSkillPrompt('runtimeReference') +
        '\n' +
        notes.map((item) => `--- ${item.label}: ${item.id}\n${item.text}`).join('\n');
    const selectedAgentAppIds = normalizeAgentAppIds(
      input.resourceAgentAppIds ?? input.resourceAgentAppId,
    );
    const rules = await Promise.all(
      selectedAgentAppIds.map((id) => resolveAgentAppContext(id, input.folderPaths)),
    );
    const loaded = await this.sources.load(input.sourceRefs);
    if (loaded.reduce((n, s) => n + s.size, 0) > 50 * 1024 * 1024)
      throw new Error('附件总大小不得超过 50 MiB');
    if (loaded.length)
      prompt +=
        '\n\n用户上传原文件（已通过 Harness 原生附件接口传入）：\n' +
        JSON.stringify(
          loaded.map((s) => ({
            sourceId: s.sourceId,
            name: s.name,
            originalAvailable: s.originalAvailable,
          })),
        );
    if (this.cancelled.has(input.idempotencyKey)) throw new Error('用户已停止本轮问答');
    const runId = randomUUID();
    let nativeId = session?.native_id ?? randomUUID();
    if (!session)
      this.store.db
        .prepare('INSERT INTO agent_sessions VALUES (?,?,?,?,?,?,?)')
        .run(
          input.sessionId,
          input.projectId,
          bundle.manifest.bundleId,
          nativeId,
          input.agentId,
          input.modelProfileId,
          Date.now(),
        );
    else {
      if (session.agent_id !== input.agentId)
        throw new Error('此会话绑定了原智能体，请新建对话后切换智能体');
      if (session.model_id !== input.modelProfileId) {
        // 模型切换保留逻辑会话与可见历史，但使用新的 Harness 原生会话，
        // 避免把不同供应商的原生日志错误地续接到一起。
        nativeId = randomUUID();
        this.store.db
          .prepare('UPDATE agent_sessions SET native_id=?,model_id=? WHERE id=?')
          .run(nativeId, input.modelProfileId, input.sessionId);
        this.store.remove('native-ready:' + input.sessionId);
        session = { ...session, native_id: nativeId, model_id: input.modelProfileId };
      }
    }
    const broker = new ToolBroker(this.store);
    const nativeAttachments = [];
    const savedUploadedFiles = this.store.get('uploaded-files:' + input.sessionId);
    const uploadedFiles: UploadedFile[] = JSON.parse(savedUploadedFiles ?? '[]');
    const bindOriginal = async (source: (typeof loaded)[number]) => {
      if (this.cancelled.has(input.idempotencyKey)) throw new Error('用户已停止本轮问答');
      const block = await this.prepareNativeAttachment(
        source,
        session?.bundle_id ?? bundle.manifest.bundleId,
      );
      if (block.type !== 'file') return block;
      const [readPath] = await bundle.runtime.request('attachmentPaths', { attachments: [block] });
      if (!readPath) throw new Error('Harness 无法映射上传文件的读取路径');
      const file = {
        sourceId: source.sourceId,
        revision: source.revision,
        name: source.name,
        mimeType: source.mimeType,
        size: source.size,
        path: readPath,
      };
      const index = uploadedFiles.findIndex((item) => item.sourceId === file.sourceId);
      if (index < 0) uploadedFiles.push(file);
      else uploadedFiles[index] = file;
      return block;
    };
    if (session && !savedUploadedFiles) {
      // Upgrade existing conversations whose raw uploads predate the readable-path index.
      const rows = this.store.db
        .prepare(
          'SELECT input FROM agent_runs WHERE session_id=? AND project_id=? ORDER BY created_at',
        )
        .all(input.sessionId, input.projectId) as Array<{ input: string }>;
      const priorRefs = new Map<string, RuntimeTurnInput['sourceRefs'][number]>();
      for (const row of rows)
        for (const ref of JSON.parse(row.input).sourceRefs ?? []) priorRefs.set(ref.sourceId, ref);
      for (const ref of priorRefs.values()) {
        if (loaded.some((source) => source.sourceId === ref.sourceId)) continue;
        const [source] = await this.sources.load([ref]).catch(() => []);
        if (source?.originalAvailable) await bindOriginal(source);
      }
    }
    for (const source of loaded.filter((s) => s.originalAvailable))
      nativeAttachments.push(await bindOriginal(source));
    this.store.set('uploaded-files:' + input.sessionId, JSON.stringify(uploadedFiles));
    const executionCwd = getSkillSessionWorkspaceDir(input.sessionId);
    await fs.mkdir(executionCwd, { recursive: true });
    const usedSkills: UsedSkills = new Map();
    const tools = await this.hostTools(
      input,
      runId,
      notes,
      loaded,
      usedSkills,
      prepared.invocations ?? [],
    );
    if (browser) tools.push(browser);
    // Keep file tools available when the first attachment arrives in a pending question.
    tools.push(
      ...uploadedFileTools(uploadedFiles, async (args, context) => {
        const executionId = randomUUID();
        const abort = () => {
          void bundle.runtime.request('cancelProcess', { runId, executionId }).catch(() => {});
        };
        context.signal.throwIfAborted();
        context.signal.addEventListener('abort', abort, { once: true });
        try {
          return await this.fileChanges.observeExecution(
            runId,
            input.folderPaths,
            () =>
              bundle.runtime.request(
                'runProcess',
                { runId, executionId, ...args },
                (args.timeoutMs ?? 30000) + 10000,
              ),
            context.signal,
          );
        } finally {
          context.signal.removeEventListener('abort', abort);
        }
      }),
    );
    const enabled = new Set<string>(
      JSON.parse(this.store.get('policy:' + input.projectId) ?? '[]'),
    );
    for (let i = tools.length - 1; i >= 0; i--)
      if (tools[i].id.startsWith('mcp.') && !enabled.has(tools[i].id)) tools.splice(i, 1);
    this.store.db
      .prepare('INSERT INTO agent_runs VALUES (?,?,?,?,?,?,?,?)')
      .run(
        runId,
        input.sessionId,
        input.projectId,
        input.turnId,
        input.idempotencyKey,
        'starting',
        JSON.stringify(input),
        Date.now(),
      );
    this.fileChanges.acceptSession(input.sessionId);
    const active: ActiveRun = {
      input,
      runtime: bundle.runtime,
      controller: new AbortController(),
      broker,
      tools,
      interactions: new Map(),
      requests: new Map(),
      responses: new Map(),
      uploadedFiles,
    };
    this.active.set(runId, active);
    broker.register(runId, tools);
    this.emit(runId, 'runtime.event', { kind: 'session.workspace', directory: executionCwd });
    for (const resource of prepared.invocations ?? []) {
      const { token: _token, ...reference } = resource;
      this.emit(runId, 'runtime.event', {
        kind: 'resource.used',
        resource: reference,
        preferenceKey: usedSkills.get(resource.resourceId)?.preference,
        draftUnavailable: usedSkills.get(resource.resourceId)?.unavailable,
      });
    }
    let evidence = { context: '', citations: [] as any[] };
    try {
      if (input.kbEnabled && !input.command)
        evidence = await this.retrieve(input, input.rawIntent, runId);
      const instructions = [
        input.systemPrompt,
        '生成可复用的技能包或独立 AI 工具时，调用 resources_draft 提交给右侧面板。修改已有技能必须绑定本轮 resourceId，通过 edits 提交文件更改，不要直接写原目录。使用技能自带脚本、或按该技能的指示调用工具时，通过 resources_skillCall 在该技能上下文中执行。普通独立调用直接使用工具。',
        ...Array.from(
          usedSkills.values(),
          (skill) =>
            '本轮技能 ' +
            skill.name +
            '（' +
            skill.resourceId +
            '）自进化' +
            (this.drafts.preference(skill.preference)
              ? '开启：如本轮发现可重复改进，请在结束前提交候选更改并说明依据。'
              : '关闭：仅在用户明确要求修改长期规则时提交更改。'),
        ),
        '复杂、多步骤任务请用 tasks_update 维护用户右侧待办列表。开工时列出计划，实际开始或完成步骤时更新；简单问答可以直接回答。',
        browser
          ? '已绑定用户右侧浏览器的页面。先调用 browser_capture，读取返回目录的摘要、截图及必要脚本证据。此工具替代技能中启动独立浏览器的采集步骤。采集失败时提示在右侧完成登录或重选页面；后续处理继续使用同一批证据。'
          : '',
        `本会话临时输出目录（也是代码执行当前目录）：${executionCwd}。AI 对话生成的 analysis.json、脚本、中间数据、界面源码、文档和最终产物全部写入此目录，使用相对路径即可；不要在工作区或技能目录新建 work/outputs 目录。技能脚本与参考文件从原技能绝对路径读取。只有用户明确要求修改现有项目文件时，才使用绝对路径写入已注册工作区。技能内容中的输出路径示例必须改写到本临时目录。`,
        input.folderPaths.length ? `已注册项目目录：${JSON.stringify(input.folderPaths)}` : '',
        ...rules.map((rule) => rule?.systemPrompt),
        evidence.context,
      ]
        .filter(Boolean)
        .join('\n\n');
      const manifestId = randomUUID();
      this.store.db.prepare('INSERT INTO agent_contexts VALUES (?,?,?)').run(
        manifestId,
        runId,
        JSON.stringify({
          instructions,
          notes,
          invocations: prepared.invocations,
          sources: input.sourceRefs,
          rules: rules.flatMap((rule) => rule?.sources ?? []),
          catalog: tools.map(({ execute, ...t }) => t),
          evidence,
        }),
      );
      this.store.status(runId, 'running');

      if (this.cancelled.has(input.idempotencyKey) || active.controller.signal.aborted)
        throw new Error('用户已停止本轮问答');
      const hasNativeHistory = Boolean(
        session && this.store.get('native-ready:' + input.sessionId),
      );
      await bundle.runtime.request(
        'start',
        {
          runId,
          sessionId: nativeId,
          agentId: input.agentId,
          modeId: input.modeId,
          model,
          cwd: executionCwd,
          prompt: input.command ? input.rawIntent : prompt,
          command: input.command,
          permissionMode: input.permissionMode,
          instructions,
          tools: tools.map(({ execute, ...tool }) => tool),
          builtinPolicies: {
            runtimeLanguage: getBuiltinSkillPrompt('runtimeLanguage'),
            runtimeContinue: getBuiltinSkillPrompt('runtimeContinue'),
            runtimeAssistant: getBuiltinSkillPrompt('runtimeAssistant'),
            runtimePlan: getBuiltinSkillPrompt('runtimePlan'),
          },
          skillCatalog: (
            await listAgentAppSlash(selectedAgentAppIds, input.folderPaths)
          ).items.filter((s) => s.kind === 'skill'),
          resume: hasNativeHistory,
          hasNativeHistory,
          history: hasNativeHistory ? [] : input.history?.slice(0, -1),
          attachments: nativeAttachments,
          temperature: input.temperature,
          topP: input.topP,
        },
        60000,
      );
      this.store.set('native-ready:' + input.sessionId, 'true');
      if (this.customTools) await this.refreshCustomTools();
      return { runId };
    } catch (e) {
      if (this.active.has(runId))
        this.emit(
          runId,
          active.controller.signal.aborted || this.cancelled.has(input.idempotencyKey)
            ? 'run.cancelled'
            : 'run.failed',
          { message: (e as Error).message },
        );
      throw e;
    }
  }
  private async retrieve(input: RuntimeTurnInput, query: string, runId: string) {
    const scopeKey = 'kb-scope:' + runId;
    const collections = this.store.get(scopeKey)
      ? JSON.parse(this.store.get(scopeKey)!)
      : input.kbCollectionId
        ? [input.kbCollectionId]
        : (await knowledgeWorkerClient.call<any[]>('listCollections')).map((c) => c.id);
    if (!collections.length) throw new Error('没有可用的知识库');
    this.store.set(scopeKey, JSON.stringify(collections));
    const searches = Number(this.store.get('kb-count:' + runId) ?? 0);
    if (searches >= 5) throw new Error('本轮知识库检索预算已用完');
    this.store.set('kb-count:' + runId, String(searches + 1));
    const result = await knowledgeWorkerClient.call<any>(
      'retrieveForChat',
      {
        query,
        collectionIds: collections,
        conversation: (input.history ?? []).filter((m) => m.role !== 'system').slice(-8),
        topK: 6,
        contextTokenBudget: 6000,
        mode: 'balanced',
        rerank: 'off',
        trace: true,
      },
      { aiModels: this.settings() },
    );
    const citations = (result.citations ?? []).map((c: any, i: number) => ({
      ...c,
      docId: c.documentId,
      score: c.finalScore,
      idx: result.evidence?.[i]?.idx,
    }));
    this.emit(runId, 'evidence.added', { citations, evidence: result.evidence ?? [] });
    return {
      context:
        result.status === 'no_match'
          ? `${result.context?.trim() || '知识库中没有足够证据。'} ${getBuiltinSkillPrompt('runtimeKnowledgeNoMatch')}`
          : result.context,
      citations,
    };
  }
  private async hostTools(
    input: RuntimeTurnInput,
    runId: string,
    notes: any[],
    sources: any[],
    usedSkills: UsedSkills = new Map(),
    explicit: Array<{ resourceId: string; resourceRevision: string }> = [],
  ): Promise<HostTool[]> {
    const tools: HostTool[] = [];
    if (input.webBrowsing) tools.push(createWebFetchTool());
    const add = (
      id: string,
      description: string,
      inputSchema: any,
      execute: HostTool['execute'],
      effects: ToolDescriptor['effects'] = ['read'],
    ) =>
      tools.push({
        id,
        name: id.replaceAll('.', '_'),
        title: id,
        description,
        revision: '1',
        inputSchema,
        effects,
        timeoutMs: 120000,
        parallelSafe: effects.every((e) => e === 'read'),
        idempotent: effects.every((e) => e === 'read'),
        execute,
      });
    const object = (properties: any, required: string[] = []) => ({
      type: 'object',
      properties,
      required,
      additionalProperties: false,
    });
    add(
      'tasks.update',
      '记录本轮复杂任务的完整待办清单。首次列出可核验的步骤，执行有进展时更新状态。只有实际完成的步骤才能标记 completed。',
      object({
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: object({
            id: { type: 'string', minLength: 1, maxLength: 80 },
            title: { type: 'string', minLength: 1, maxLength: 160 },
            status: { type: 'string', enum: ['pending', 'running', 'completed'] },
          }, ['id', 'title', 'status']),
        },
      }, ['tasks']),
      async (args) => {
        const tasks = args.tasks.map(({ id, title, status }) => ({ id, title, status }));
        if (new Set(tasks.map((item) => item.id)).size !== tasks.length)
          throw new Error('待办标识不能重复');
        this.emit(runId, 'runtime.event', { kind: 'tasks.updated', tasks });
        return { count: tasks.length };
      },
    );
    const str = { type: 'string', minLength: 1, maxLength: 8000 };
    add(
      'model.generate',
      '使用当前对话模型独立处理一项明确的文本任务。传入业务指令及用户输入，返回生成的文本；子调用没有工具。',
      object(
        {
          instruction: { type: 'string', minLength: 1, maxLength: 40000 },
          input: { type: 'string', minLength: 1, maxLength: 100000 },
        },
        ['instruction', 'input'],
      ),
      (args, context) =>
        this.generateWithModel(input.modelProfileId, args.instruction, args.input, context.signal),
      ['network'],
    );
    const workspacePath = async (value: string) => {
      const outputDir = getSkillSessionWorkspaceDir(input.sessionId);
      const relative = path.isAbsolute(value) ? path.relative(outputDir, value) : value;
      if (relative && !relative.split(/[\\/]/).includes('..') && !path.isAbsolute(relative)) {
        const generated = await safeExistingPath(outputDir, relative).catch(() => null);
        if (generated) return generated;
      }
      if (path.isAbsolute(value)) {
        for (const root of input.folderPaths) {
          const rel = path.relative(root, value);
          if (rel && !rel.startsWith('..') && !path.isAbsolute(rel))
            return safeExistingPath(root, rel);
        }
        throw new Error('路径不属于当前项目');
      }
      if (!input.folderPaths.length) throw new Error('项目没有配置工作区');
      return safeExistingPath(input.folderPaths[0], value);
    };
    add(
      'workspace.read',
      '读取会话 temp 或当前项目内的 UTF-8 文件；相对路径优先查找 temp，项目文件可用绝对路径',
      object({ path: str }, ['path']),
      async (args) => {
        const file = await workspacePath(args.path);
        if ((await fs.stat(file)).size > 1024 * 1024) throw new Error('文件超过读取限制');
        return { path: args.path, content: await fs.readFile(file, 'utf8') };
      },
    );
    add(
      'workspace.write',
      '写入 UTF-8 文件：相对路径写入会话 temp（analysis.json 等产物均在此）；仅明确修改项目时使用项目绝对路径。父目录必须存在，禁止符号链接逃逸',
      object({ path: str, content: { type: 'string', maxLength: 1000000 } }, ['path', 'content']),
      async (args) => {
        const outputDir = getSkillSessionWorkspaceDir(input.sessionId);
        const relative = path.relative(outputDir, path.resolve(outputDir, args.path));
        if (
          !path.isAbsolute(args.path) ||
          (relative && !relative.split(/[\\/]/).includes('..') && !path.isAbsolute(relative))
        ) {
          const result = await writeWorkspaceFile([outputDir], args.path, args.content);
          return { ...result, path: path.resolve(outputDir, args.path) };
        }
        return this.fileChanges.write(runId, input.folderPaths, args.path, args.content);
      },
      ['write'],
    );
    add(
      'workspace.list',
      '列出当前项目内一个目录',
      object({ path: { type: 'string', default: '.' } }),
      async (args) => {
        const directory =
          !args.path || args.path === '.' ? input.folderPaths[0] : await workspacePath(args.path);
        if (!directory) throw new Error('没有工作区');
        return {
          entries: (await fs.readdir(directory, { withFileTypes: true }))
            .slice(0, 500)
            .map((item) => ({ name: item.name, directory: item.isDirectory() })),
        };
      },
    );
    add(
      'workspace.search',
      '在当前项目文本文件中搜索，不扫描依赖、隐藏目录或二进制文件',
      object({ query: str }, ['query']),
      async (args, context) => {
        const matches: any[] = [];
        let scanned = 0;
        const scan = async (directory: string, depth: number, root: string) => {
          if (depth > 6 || scanned > 2000 || matches.length >= 50) return;
          for (const item of await fs.readdir(directory, { withFileTypes: true })) {
            context.signal.throwIfAborted();
            if (item.name.startsWith('.') || ['node_modules', 'dist'].includes(item.name)) continue;
            const full = path.join(directory, item.name);
            if (item.isDirectory()) await scan(full, depth + 1, root);
            else if (
              item.isFile() &&
              /\.(md|txt|ts|tsx|js|json|py|html|css|yml|yaml)$/.test(item.name)
            ) {
              scanned++;
              if ((await fs.stat(full)).size > 128000) continue;
              const lines = (await fs.readFile(full, 'utf8')).split('\n');
              lines.forEach((line, index) => {
                if (matches.length < 50 && line.includes(args.query))
                  matches.push({
                    path: path.relative(root, full),
                    root,
                    line: index + 1,
                    text: line.slice(0, 500),
                  });
              });
            }
            if (matches.length >= 50) return;
          }
        };
        for (const root of input.folderPaths) await scan(root, 0, root);
        return { matches, scanned };
      },
    );
    add('notes.read', '读取本轮用户引用的笔记快照', object({ id: str }, ['id']), async (args) => {
      const note = notes.find((n) => n.id === args.id);
      if (!note) throw new Error('笔记未被当前问答引用');
      return note;
    });
    const textSources = sources.filter((s) => s.encoding === 'utf8' || s.derivedText);
    if (textSources.length) {
      add(
        'attachments.read',
        '按 sourceId 读取本轮附件的解析正文；原件与解析结果分开存储',
        object({ sourceId: str }, ['sourceId']),
        async (args) => {
          const source = textSources.find((s) => s.sourceId === args.sourceId);
          if (!source) throw new Error('附件未绑定当前轮');
          if (!source.derivedText && source.encoding === 'base64')
            throw new Error('此附件没有可用的解析正文');
          return {
            sourceId: source.sourceId,
            name: source.name,
            text: (source.derivedText || source.content).slice(0, 60000),
            originalAvailable: source.originalAvailable,
          };
        },
      );
      add(
        'attachments.extract',
        '读取本轮附件的宿主解析结果',
        object({ sourceId: str }, ['sourceId']),
        async (args) => {
          const source = textSources.find((s) => s.sourceId === args.sourceId);
          if (!source) throw new Error('UNKNOWN_ATTACHMENT');
          return {
            sourceId: source.sourceId,
            name: source.name,
            text: source.derivedText || (source.encoding === 'utf8' ? source.content : ''),
          };
        },
      );
      add(
        'attachments.search',
        '在本轮附件的解析正文中搜索',
        object({ query: str }, ['query']),
        async (args) => ({
          matches: textSources.flatMap((s) => {
            const text = s.derivedText || (s.encoding === 'utf8' ? s.content : '');
            const index = text.indexOf(args.query);
            return index < 0
              ? []
              : [
                  {
                    sourceId: s.sourceId,
                    name: s.name,
                    offset: index,
                    text: text.slice(Math.max(0, index - 150), index + 600),
                  },
                ];
          }),
        }),
      );
    }
    add(
      'artifact.create',
      '创建本轮产物快照并返回可供 FilePreview 使用的 sourceRef。优先用 path 读取会话 temp 目录下已生成的文件；也可传 encoding/content。不要把二进制内容放入界面源码。',
      object(
        {
          name: str,
          mimeType: str,
          path: str,
          encoding: { type: 'string', enum: ['utf8', 'base64'] },
          content: { type: 'string', maxLength: 15000000 },
        },
        ['name', 'mimeType'],
      ),
      async (args) => {
        let content = args.content;
        let encoding = args.encoding;
        if (args.path !== undefined) {
          if (content !== undefined || encoding !== undefined)
            throw new Error('AMBIGUOUS_ARTIFACT_INPUT');
          const outputDir = getSkillSessionWorkspaceDir(input.sessionId);
          const relative = path.isAbsolute(args.path)
            ? path.relative(outputDir, args.path)
            : args.path;
          const file = await safeExistingPath(outputDir, relative);
          const stat = await fs.stat(file);
          if (!stat.isFile() || stat.size > 10 * 1024 * 1024)
            throw new Error('ARTIFACT_TOO_LARGE_OR_NOT_FILE');
          content = (await fs.readFile(file)).toString('base64');
          encoding = 'base64';
        }
        const artifact = await this.artifacts.create(runId, { ...args, content, encoding });
        const sourceRef = await this.sources.save({
          name: artifact.name,
          mimeType: artifact.mimeType,
          content,
          encoding,
          sourceId: 'artifact:' + artifact.id,
        });
        this.emit(runId, 'artifact.created', { artifact, sourceRef });
        return { ...artifact, sourceRef };
      },
      ['write'],
    );
    add(
      'artifact.open',
      '在问答结果中显示本轮产物卡片，由用户查看或保存；不执行文件',
      object({ id: str }, ['id']),
      async (args) => {
        const artifact = await this.artifacts.load(args.id);
        if (artifact.metadata.runId !== runId) throw new Error('ARTIFACT_NOT_BOUND_TO_RUN');
        this.emit(runId, 'artifact.opened', { artifact: artifact.metadata });
        return { displayed: true, artifact: artifact.metadata };
      },
    );
    if (input.kbEnabled) {
      add(
        'knowledge.search',
        '在当前问答启用的知识库范围补充检索并生成可追踪引用',
        object({ query: str }, ['query']),
        async (args) => this.retrieve(input, args.query, runId),
      );
      add(
        'knowledge.chunk',
        '读取本轮检索到的知识库片段',
        object({ chunkId: str }, ['chunkId']),
        async (args) => {
          const allowed = this.store
            .events(runId)
            .filter((e) => e.type === 'evidence.added')
            .some((e) => (e.payload.citations as any[]).some((c) => c.chunkId === args.chunkId));
          if (!allowed) throw new Error('片段不属于本轮证据');
          return knowledgeWorkerClient.call('getChunk', args.chunkId);
        },
      );
    }
    const slash = await listAgentAppSlash(
      input.resourceAgentAppIds ?? input.resourceAgentAppId,
      input.folderPaths,
    );
    const bindSkill = async (item: DAgentAppSlashItem) => {
      if (item.kind !== 'skill' || usedSkills.has(item.resourceId)) return;
      const skill: UsedSkill = {
        name: item.label,
        resourceId: item.resourceId,
        preference:
          item.scope === 'application' || !item.rootPath
            ? item.resourceId
            : 'project:' + path.resolve(item.rootPath, ...(item.directoryPath || [])),
      };
      try {
        skill.base = await this.drafts.capture(item);
      } catch (error) {
        skill.unavailable = error instanceof Error ? error.message : '技能文件不可读';
      }
      usedSkills.set(item.resourceId, skill);
    };
    for (const invocation of explicit) {
      const item = slash.items.find(
        (s) =>
          s.resourceId === invocation.resourceId &&
          s.resourceRevision === invocation.resourceRevision,
      );
      if (item) await bindSkill(item);
    }
    add(
      'resources.skillCall',
      '在已引用技能上下文中执行该技能要求的工具，提供已登记的工具名和原始参数',
      object({ resourceId: str, name: str, args: { type: 'object' } }, [
        'resourceId',
        'name',
        'args',
      ]),
      async (args, context) => {
        const active = this.active.get(runId);
        const skill = usedSkills.get(args.resourceId);
        const tool = active?.tools.find((t) => t.name === args.name || t.id === args.name);
        if (!active || !skill || !tool || tool.id.startsWith('resources.'))
          throw Error('无效的技能调用上下文');
        return active.broker.execute(tool.name, args.args, randomUUID(), {
          ...context,
          nested: true,
          emit: (type, payload) =>
            context.emit(type, { ...payload, ownerSkillId: skill.resourceId }),
        });
      },
    );
    add(
      'resources.draft',
      '创建待用户保存的资源草稿。skill 的 edits 为相对路径与完整文本，null 表示删除。更改传 resourceId；自进化关闭时 userRequest 必须引用本轮用户明确要求改技能的原话。tool 传 plugin（identifier、description、inputSchema、outputSchema、tests），tests 项含 name、input、expected。code 为 function execute(input) 函数。',
      draftSchema,
      async (args) => {
        const used = usedSkills.get(args.resourceId);
        if (used?.unavailable) throw Error(used.unavailable);
        const base = used?.base;
        if (args.resourceId && (!base || args.kind !== 'skill'))
          throw Error('请先加载本轮要修改的技能');
        if (
          base &&
          !this.drafts.preference(base.preference) &&
          (!args.userRequest || !input.rawIntent.includes(args.userRequest))
        )
          throw Error('此技能自进化已关闭，需用户明确要求修改');
        const draft = this.drafts.stage(runId, args, base);
        this.emit(runId, 'runtime.event', { kind: 'resource.draft', draft });
        return draft;
      },
      ['write'],
    );
    add(
      'resources.tryTool',
      '在隔离 Worker 中使用本轮刚创建的工具。传入 resources_draft 返回的草稿 ID 和工具参数。',
      object({ id: str, input: { type: 'object' } }, ['id', 'input']),
      (args, context) => this.drafts.runTool(runId, args.id, args.input, context.signal),
      ['execute'],
    );
    add('resources.list', '列出当前业务资源来源中的 Skill 和命令', object({}), async () => slash);
    add(
      'resources.load',
      '按稳定 resourceId 和 revision 加载当前 Skill 或命令',
      object({ resourceId: str, revision: str }, ['resourceId', 'revision']),
      async (args) => {
        const item = slash.items.find(
          (s) => s.resourceId === args.resourceId && s.resourceRevision === args.revision,
        );
        if (!item) throw new Error('资源版本已失效');
        const token = '__momo_resource_token__';
        const result = await prepareAgentAppSubmit({
          agentAppIds: normalizeAgentAppIds(input.resourceAgentAppIds ?? input.resourceAgentAppId),
          folderPaths: input.folderPaths,
          content: token,
          displayContent: item.label,
          invocations: [{ ...item, token }],
        });
        if (result.action === 'deny') throw new Error(result.reason);
        await bindSkill(item);
        const base = usedSkills.get(item.resourceId);
        const draftUnavailable = base?.unavailable;
        const {
          rootPath: _root,
          directoryPath: _directory,
          entryFile: _entry,
          ...reference
        } = item;
        this.emit(runId, 'runtime.event', {
          kind: 'resource.used',
          resource: reference,
          preferenceKey: base?.preference,
          draftUnavailable,
        });
        return {
          resourceId: item.resourceId,
          revision: item.resourceRevision,
          content: base
            ? result.content +
              '\n本轮技能 resourceId=' +
              item.resourceId +
              '；' +
              (this.drafts.preference(base.preference)
                ? '允许自进化，有可复用改进时调用 resources_draft 提交草稿。'
                : '自进化已关闭，仅应按用户明确要求修改技能。')
            : result.content,
          draftUnavailable,
        };
      },
    );
    for (const mcp of getMcpHub().listTools()) {
      tools.push({
        id: 'mcp.' + mcp.name,
        name: 'mcp_' + createHash('sha256').update(mcp.name).digest('hex').slice(0, 24),
        title: mcp.name,
        description: mcp.description ?? mcp.name,
        revision: createHash('sha256').update(JSON.stringify(mcp)).digest('hex'),
        inputSchema: mcp.inputSchema ?? { type: 'object' },
        effects: ['network'],
        timeoutMs: 65000,
        parallelSafe: false,
        idempotent: false,
        execute: async (args, context) => {
          context.signal.throwIfAborted();
          const result = await getMcpHub().callToolStructured(
            { name: mcp.name, arguments: args },
            context.signal,
          );
          if (result.isError)
            throw new Error('MCP 工具返回错误：' + JSON.stringify(result.content));
          return result;
        },
      });
    }
    tools.push(...(this.customTools?.pluginTools() ?? []));
    return tools;
  }
  async toolCatalog(projectId: string) {
    const enabled = new Set<string>(JSON.parse(this.store.get('policy:' + projectId) ?? '[]'));
    const entries = getMcpHub()
      .listTools()
      .map((tool) => ({
        id: 'mcp.' + tool.name,
        title: tool.name,
        description: tool.description,
        inputSchema: tool.inputSchema,
        source: 'mcp',
        enabled: enabled.has('mcp.' + tool.name),
        effects: ['network'],
      }));
    return {
      projectId,
      entries,
      builtins: [
        'model.generate',
        'attachments.list',
        'attachments.readFile',
        'execution.run',
        'workspace.read',
        'workspace.write',
        'workspace.list',
        'workspace.search',
        'notes.read',
        'attachments.read',
        'attachments.extract',
        'attachments.search',
        'artifact.create',
        'artifact.open',
        'knowledge.search',
        'knowledge.chunk',
        'resources.list',
        'resources.load',
        'resources.skillCall',
        'resources.draft',
        'resources.tryTool',
      ],
    };
  }
  async setToolPolicy(projectId: string, ids: string[]) {
    const catalog = await this.toolCatalog(projectId);
    if (!Array.isArray(ids) || ids.some((id) => !catalog.entries.some((t) => t.id === id)))
      throw new Error('INVALID_TOOL_POLICY');
    this.store.set('policy:' + projectId, JSON.stringify([...new Set(ids)]));
    return true;
  }
  async respond(input: RunResponse) {
    const active = this.active.get(input.runId);
    if (!active) throw new Error('运行已结束');
    const pending = active.responses.get(input.requestId);
    if (pending) return pending;
    const response = this.respondToInteraction(active, input);
    active.responses.set(input.requestId, response);
    try {
      await response;
    } finally {
      active.responses.delete(input.requestId);
    }
  }
  private async respondToInteraction(active: ActiveRun, input: RunResponse) {
    const request = active.requests.get(input.requestId);
    if (!request) throw new Error('追问已结束，请继续当前对话');
    const host = active.interactions.get(input.requestId);
    if (host) {
      if (!['allowed-once', 'rejected'].includes(input.decision!))
        throw new Error('INVALID_DECISION');
      active.interactions.delete(input.requestId);
      host.resolve(input);
      this.emit(input.runId, 'interaction.resolved', { requestId: input.requestId });
      return;
    }
    if (request.kind === 'approval') {
      await active.runtime.request('respond', input);
      return;
    }
    const questions = request.questions ?? [];
    if (
      !Array.isArray(input.answers) ||
      input.answers.length !== questions.length ||
      input.decision
    )
      throw new Error('INVALID_ANSWERS');
    const ids = new Set<string>();
    const refs = input.answers.flatMap((answer) => {
      const question = questions.find((q) => q.id === answer.id);
      if (
        !question ||
        ids.has(answer.id) ||
        !Array.isArray(answer.selected) ||
        answer.selected.some(
          (label) => !question.options?.some((option) => option.label === label),
        ) ||
        (!question.multiSelect && answer.selected.length > 1) ||
        (answer.custom !== undefined &&
          (typeof answer.custom !== 'string' || answer.custom.length > 32000)) ||
        (answer.sourceRefs !== undefined &&
          (!isFileQuestion(question) || !Array.isArray(answer.sourceRefs))) ||
        (!answer.selected.length && !answer.custom?.trim() && !answer.sourceRefs?.length)
      )
        throw new Error('INVALID_ANSWER');
      ids.add(answer.id);
      return answer.sourceRefs ?? [];
    });
    if (!refs.length) {
      await active.runtime.request('respond', {
        ...input,
        answers: input.answers.map(({ sourceRefs: _refs, ...answer }) => answer),
      });
      return;
    }
    const combinedRefs = [
      ...new Map([...active.input.sourceRefs, ...refs].map((ref) => [ref.sourceId, ref])).values(),
    ];
    validateTurn({ ...active.input, sourceRefs: combinedRefs });
    const sources = await this.sources.load(combinedRefs);
    if (sources.reduce((total, source) => total + source.size, 0) > 50 * 1024 * 1024)
      throw new Error('附件总大小不得超过 50 MiB');
    const added: UploadedFile[] = [];
    for (const ref of refs) {
      const source = sources.find((item) => item.sourceId === ref.sourceId)!;
      if (!source.originalAvailable) throw new Error('请选择原始文件');
      active.controller.signal.throwIfAborted();
      const block = await this.prepareNativeAttachment(
        source,
        this.store.session(active.input.sessionId)?.bundle_id,
        true,
      );
      const [readPath] = await active.runtime.request<string[]>('attachmentPaths', {
        attachments: [block],
      });
      if (!readPath) throw new Error('Harness 无法映射上传文件的读取路径');
      added.push({
        sourceId: source.sourceId,
        revision: source.revision,
        name: source.name,
        mimeType: source.mimeType,
        size: source.size,
        path: readPath,
      });
    }
    active.controller.signal.throwIfAborted();
    if (!active.requests.has(input.requestId)) throw new Error('追问已结束');
    for (const file of added) {
      const index = active.uploadedFiles.findIndex((item) => item.sourceId === file.sourceId);
      if (index < 0) active.uploadedFiles.push(file);
      else active.uploadedFiles[index] = file;
    }
    if (added.length) {
      active.input.sourceRefs = combinedRefs;
      this.store.set(
        'uploaded-files:' + active.input.sessionId,
        JSON.stringify(active.uploadedFiles),
      );
      this.store.db
        .prepare('UPDATE agent_runs SET input=? WHERE id=?')
        .run(JSON.stringify(active.input), input.runId);
      this.store.audit(input.runId, 'interaction.files', {
        requestId: input.requestId,
        files: added,
      });
    }
    // Native answers remain text-only; paths come from verified host attachments, never typed input.
    await active.runtime.request('respond', {
      runId: input.runId,
      requestId: input.requestId,
      answers: input.answers.map(({ sourceRefs, ...answer }) => ({
        ...answer,
        custom: sourceRefs?.length
          ? [
              answer.custom,
              '用户已选择原文件，可直接使用 attachments_list / attachments_readFile / execution_run 读取：',
              JSON.stringify(
                added.filter((file) => sourceRefs.some((ref) => ref.sourceId === file.sourceId)),
              ),
            ]
              .filter(Boolean)
              .join('\n')
          : answer.custom,
      })),
    });
  }
  async cancelPending(input: { runId?: string; sessionId?: string; idempotencyKey?: string }) {
    if (input.idempotencyKey && this.starting.has(input.sessionId ?? ''))
      this.cancelled.add(input.idempotencyKey);
    const runId =
      input.runId ??
      [...this.active].find(
        ([, run]) =>
          run.input.sessionId === input.sessionId &&
          run.input.idempotencyKey === input.idempotencyKey,
      )?.[0];
    if (runId) await this.cancel(runId);
  }
  async cancel(runId: string) {
    const pending = this.cancellations.get(runId);
    if (pending) return pending;
    const active = this.active.get(runId);
    if (!active) return;
    this.store.status(runId, 'cancelling');
    active.controller.abort(new Error('用户停止生成'));
    const cancellation = (async () => {
      await active.runtime.request('cancel', { runId });
      // A cancel acknowledgement only requests interruption. Wait for the native terminal
      // event before reusing its session, otherwise its agent can still be busy.
      await new Promise<void>((resolve, reject) => {
        const deadline = Date.now() + 15000;
        const check = () => {
          if (!this.active.has(runId)) return resolve();
          if (Date.now() >= deadline) return reject(new Error('停止尚未完成，请稍后重新发送'));
          setTimeout(check, 25);
        };
        check();
      });
    })();
    this.cancellations.set(runId, cancellation);
    try {
      await cancellation;
    } finally {
      this.cancellations.delete(runId);
    }
  }
  async dispose() {
    this.closing = true;
    for (const active of this.active.values()) active.controller.abort(new Error('应用关闭'));
    await Promise.allSettled([...this.launches.values()]);
    await Promise.allSettled(
      [...this.liveProcesses].map(async (runtime) => {
        await runtime.dispose();
        this.liveProcesses.delete(runtime);
      }),
    );
    this.runtimes.clear();
  }
}
