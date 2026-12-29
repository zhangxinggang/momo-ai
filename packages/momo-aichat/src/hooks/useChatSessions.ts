import type { PermissionMode, RuntimeCommand } from '@momo/harness/contracts';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { IChatStreamMessage } from '../adapters/types';
import { useAiChatConfig } from '../contexts/AiChatConfigContext';
import { executeRuntimeTurn } from '../runtime/execute';
import { emptyProjection, reduceRunEvent, type RunProjection } from '../runtime/projection';
import {
  AI_CHAT_SESSIONS_UPDATED_EVENT,
  buildStorageKeys,
  generateId,
  generateMessageId,
  generateSessionTitle,
  type EAgentMode,
  type IChatAttachmentMeta,
  type IChatGeneratedView,
  type IChatMessage,
  type IChatRequestSnapshot,
  type IChatSession,
  type INoteSnapshot,
} from '../types/chat';
import type { ISlashInvocation } from '../types/slash-command';
import { continuationContext, latestConversationSources } from '../utils/chat-continuation';
import { formatResponseTime, normalizeChatUsage } from '../utils/chat-stats';
import {
  ensureNoteSnapshots,
  expandNoteMentionsWithSnapshots,
  findNoteMentions,
  normalizeNotePath,
} from '../utils/note-mention';
import {
  buildSlashInvocationToken,
  findSlashInvocationTokens,
  slashTokensToPlainText,
} from '../utils/slash-token';
import { withArtifactSources } from '../utils/view-sources';
import { useChatSync } from './useChatSync';

export interface IUseChatSessionsOptions {
  /** 弹窗/子模块挂载时固定选中该会话，不恢复侧栏持久化的 CURRENT_SESSION_ID */
  bootstrapSessionId?: string | null;
  /** bootstrap 会话标题；空消息时不落库 */
  bootstrapSessionTitle?: string | null;
}

function toApiUserContent(
  displayContent: string,
  snapshots: Record<string, INoteSnapshot>,
): string {
  return expandNoteMentionsWithSnapshots(displayContent, snapshots);
}

/** 历史用户轮次优先复用首次发送时冻结的实际请求，确保 Skill/Command 在后续上下文中持续生效。 */
function toHistoricalApiUserContent(
  message: IChatMessage,
  snapshots: Record<string, INoteSnapshot>,
): string {
  const frozenContent = message.requestSnapshot?.apiContent || message.content;
  return toApiUserContent(slashTokensToPlainText(frozenContent), snapshots);
}

function hasApiMessageContent(message: IChatMessage): boolean {
  return Boolean(
    message.content?.trim() ||
    (message.role === 'user' && message.requestSnapshot?.apiContent?.trim()),
  );
}

function createBootstrapSession(sessionId: string, title?: string | null): IChatSession {
  return {
    id: sessionId,
    title: (title ?? '').trim() || '新对话',
    messages: [],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
}

/** bootstrap 会话是否已有真实问答（仅 system 不算） */
function hasBootstrapQaMessages(session: IChatSession): boolean {
  return (session.messages ?? []).some(
    (message) => message.role === 'user' || message.role === 'assistant',
  );
}

/** 兼容旧会话：从最近一次请求或回复统计中恢复会话使用的模型。 */
function resolveSessionModelId(session: IChatSession | undefined): string | undefined {
  if (!session) return undefined;
  if (session.modelId?.trim()) return session.modelId;
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const modelId = session.messages[index].requestSnapshot?.modelId;
    if (modelId?.trim()) return modelId;
  }
  for (let index = session.messages.length - 1; index >= 0; index -= 1) {
    const modelId = session.messages[index].stats?.model;
    if (modelId?.trim()) return modelId;
  }
  return undefined;
}

function mergeBootstrapSession(
  sessions: IChatSession[],
  bootstrapSessionId: string | null,
  bootstrapSessionTitle?: string | null,
): IChatSession[] {
  if (!bootstrapSessionId) {
    return sessions;
  }
  if (sessions.some((session) => session.id === bootstrapSessionId)) {
    return sessions;
  }
  return [createBootstrapSession(bootstrapSessionId, bootstrapSessionTitle), ...sessions];
}

async function collectAndEnsureSnapshots(
  userMessages: Array<{ content: string }>,
  currentContent: string,
  existingSnapshots: Record<string, INoteSnapshot>,
  readContent: (path: string) => Promise<string>,
): Promise<Record<string, INoteSnapshot>> {
  const allPaths: string[] = [];
  for (const msg of userMessages) {
    for (const m of findNoteMentions(msg.content)) {
      allPaths.push(normalizeNotePath(m.path));
    }
  }
  for (const m of findNoteMentions(currentContent)) {
    allPaths.push(normalizeNotePath(m.path));
  }
  if (allPaths.length === 0) {
    return existingSnapshots;
  }
  return ensureNoteSnapshots(allPaths, existingSnapshots, readContent);
}

/**
 * 会话状态管理Hook
 * 提供会话的创建、切换、删除等功能
 */
export const useChatSessions = (options?: IUseChatSessionsOptions) => {
  const bootstrapSessionId = options?.bootstrapSessionId ?? null;
  const bootstrapSessionTitle = options?.bootstrapSessionTitle ?? null;
  const bootstrapSessionIdRef = useRef(bootstrapSessionId);
  const bootstrapSessionTitleRef = useRef(bootstrapSessionTitle);
  bootstrapSessionIdRef.current = bootstrapSessionId;
  bootstrapSessionTitleRef.current = bootstrapSessionTitle;
  const {
    callAIChatStream,
    viewGeneration,
    runtime,
    superpowerPrompts,
    workspace,
    getIsAuthenticated,
    defaultModel,
    storageKeyPrefix = 'momo-aichat',
    chatStorage,
    chatSync: chatSyncAdapter,
    isImageModel,
    noteReferences,
    beforeSubmitPrompt,
    loadChatSources,
  } = useAiChatConfig();
  const storageKeys = useMemo(() => buildStorageKeys(storageKeyPrefix), [storageKeyPrefix]);
  const isAuthenticated = getIsAuthenticated?.() ?? false;
  const chatSync = useChatSync();
  const [sessions, setSessions] = useState<IChatSession[]>([]);
  const sessionsRef = useRef<IChatSession[]>([]);
  sessionsRef.current = sessions;
  const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
  const [currentModel, setCurrentModel] = useState<string>(() => {
    const initial = defaultModel?.trim();
    return initial || 'Qwen/Qwen3-Next-80B-A3B-Instruct';
  });
  // 高级设置：温度、top_p、系统提示词（系统提示词默认不生效，仅作占位展示）
  const [temperature, setTemperature] = useState<number>(0.7);
  const [topP, setTopP] = useState<number>(0.9);
  const [systemPrompt, setSystemPrompt] = useState<string>('');

  const temperatureRef = useRef(temperature);
  const topPRef = useRef(topP);
  const systemPromptRef = useRef(systemPrompt);
  /** 草稿对话待归属的项目（首次发送时写入 session.projectId） */
  const pendingProjectIdRef = useRef<string | null>(null);
  const [pendingProjectId, setPendingProjectIdState] = useState<string | null>(null);
  const setPendingProjectId = useCallback((projectId: string | null) => {
    pendingProjectIdRef.current = projectId;
    setPendingProjectIdState(projectId);
  }, []);

  useEffect(() => {
    temperatureRef.current = temperature;
  }, [temperature]);
  useEffect(() => {
    topPRef.current = topP;
  }, [topP]);
  useEffect(() => {
    systemPromptRef.current = systemPrompt;
  }, [systemPrompt]);

  // RAG：知识库开关与当前集合
  const [kbEnabled, setKbEnabled] = useState<boolean>(false);
  const [kbCollectionId, setKbCollectionId] = useState<string | undefined>(undefined);
  const [agentMode, setAgentMode] = useState<EAgentMode>('ask');
  const kbEnabledRef = useRef(kbEnabled);
  const kbCollectionIdRef = useRef(kbCollectionId);
  const agentModeRef = useRef(agentMode);
  useEffect(() => {
    kbEnabledRef.current = kbEnabled;
  }, [kbEnabled]);
  useEffect(() => {
    kbCollectionIdRef.current = kbCollectionId;
  }, [kbCollectionId]);
  useEffect(() => {
    agentModeRef.current = agentMode;
  }, [agentMode]);
  // 存储每个会话的AbortController，用于中断流式响应
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());
  /** 流式 generation 令牌：用于忽略错误/停止后的延迟 chunk 更新 */
  const streamTokensRef = useRef<Map<string, symbol>>(new Map());
  const clearingSessionsRef = useRef(new Set<string>());
  const contextVersionsRef = useRef(new Map<string, number>());
  // 标记是否已经进行过登录后的数据同步
  const [hasSyncedAfterLogin, setHasSyncedAfterLogin] = useState(false);

  const saveTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const autoCreateTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const hasLoadedFromStorageRef = useRef(false);
  const chatStorageRef = useRef(chatStorage);
  const storageKeysRef = useRef(storageKeys);
  chatStorageRef.current = chatStorage;
  storageKeysRef.current = storageKeys;

  // 获取当前活跃会话
  const currentSession = sessions.find((session) => session.id === currentSessionId) || null;
  const currentProjectId =
    currentSession?.projectId ?? (currentSessionId ? null : pendingProjectId);
  const [draftPermission, setDraftPermission] = useState<PermissionMode>('danger-full-access');
  const permissionMode = currentSession
    ? (currentSession.permissionMode ?? 'danger-full-access')
    : draftPermission;

  // 获取指定会话的生成状态
  const isSessionGenerating = useCallback(
    (sessionId: string) => {
      const session = sessions.find((s) => s.id === sessionId);
      if (!session) {
        return false;
      }
      if (session.isLoading) {
        return true;
      }
      return session.messages.some((m) => m.isLoading);
    },
    [sessions],
  );

  const isAILoading =
    currentSession?.isLoading ||
    false ||
    (currentSession?.messages.some((m) => m.isLoading) ?? false);

  // 清除会话生成态（停止按钮、错误/超时兜底、持久化恢复后均可调用）
  const clearSessionGeneratingState = useCallback(
    (sessionId: string, options?: { appendStoppedMark?: boolean }) => {
      streamTokensRef.current.delete(sessionId);
      abortControllersRef.current.delete(sessionId);

      setSessions((prevSessions) =>
        prevSessions.map((s) => {
          if (s.id !== sessionId) {
            return s;
          }

          const loadingMessage = s.messages.find((m) => m.isLoading);
          // 清除生成态不更新 updatedAt，避免切换历史时侧栏误重排
          if (!loadingMessage) {
            return { ...s, isLoading: false };
          }

          const hasContent = Boolean(loadingMessage.content?.trim());
          const hasThinking = Boolean(loadingMessage.thinkingContent?.trim());

          if (loadingMessage.generatedView) {
            return {
              ...s,
              messages: s.messages.map((msg) =>
                msg.id === loadingMessage.id
                  ? {
                      ...msg,
                      isLoading: false,
                      generatedView: { ...loadingMessage.generatedView!, status: 'stopped' },
                    }
                  : msg,
              ),
              isLoading: false,
            };
          }

          if (!hasContent) {
            if (hasThinking) {
              return {
                ...s,
                messages: s.messages.map((msg) =>
                  msg.id === loadingMessage.id ? { ...msg, isLoading: false } : msg,
                ),
                isLoading: false,
              };
            }
            return {
              ...s,
              messages: s.messages.filter((m) => m.id !== loadingMessage.id),
              isLoading: false,
            };
          }

          const stoppedSuffix =
            options?.appendStoppedMark && !loadingMessage.content.includes('[生成已停止]')
              ? '\n\n[生成已停止]'
              : '';

          return {
            ...s,
            messages: s.messages.map((msg) =>
              msg.id === loadingMessage.id
                ? {
                    ...msg,
                    content: stoppedSuffix ? msg.content + stoppedSuffix : msg.content,
                    isLoading: false,
                  }
                : msg,
            ),
            isLoading: false,
          };
        }),
      );
    },
    [],
  );

  // 防抖保存到持久化存储（仅在游客模式下）
  const debouncedSave = useCallback(
    (
      sessionsToSave: IChatSession[],
      currentId: string | null,
      modelId?: string,
      immediate = false,
    ) => {
      // 如果用户已登录，不写入本地持久化
      if (isAuthenticated) {
        return;
      }

      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }

      const save = () => {
        try {
          const pinnedId = bootstrapSessionIdRef.current;
          // bootstrap 未问答（空或仅 system）不写入历史
          const persistableSessions = sessionsToSave.filter((session) => {
            if (pinnedId && session.id === pinnedId && !hasBootstrapQaMessages(session)) {
              return false;
            }
            return true;
          });
          chatStorage.setItem(storageKeys.CHAT_SESSIONS, JSON.stringify(persistableSessions));

          const pinnedEmpty =
            pinnedId &&
            currentId === pinnedId &&
            !persistableSessions.some((session) => session.id === pinnedId);
          if (currentId && !pinnedEmpty) {
            chatStorage.setItem(storageKeys.CURRENT_SESSION_ID, currentId);
          }
          if (modelId) {
            chatStorage.setItem(storageKeys.CURRENT_MODEL, modelId);
          }
        } catch (error) {
          console.error('保存会话数据失败:', error);
        }
      };
      if (immediate) save();
      else saveTimeoutRef.current = setTimeout(save, 500);
    },
    [chatStorage, isAuthenticated, storageKeys],
  );

  // 更新会话元数据（CLI session 等）
  const updateSessionMeta = useCallback(
    (sessionId: string, updates: Partial<IChatSession>) => {
      setSessions((prev) => {
        const prevSessions = Array.isArray(prev) ? prev : [];
        // 元数据变更不 bump updatedAt，避免纯切换导致侧栏重排
        const updated = prevSessions.map((session) =>
          session.id === sessionId ? { ...session, ...updates } : session,
        );
        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  const setPermissionMode = useCallback(
    async (mode: PermissionMode) => {
      if (currentSessionId) {
        await runtime?.port.setPermission?.(currentSessionId, mode);
        updateSessionMeta(currentSessionId, { permissionMode: mode });
      } else setDraftPermission(mode);
    },
    [currentSessionId, runtime, updateSessionMeta],
  );

  // 设置当前模型并持久化
  const handleSetCurrentModel = useCallback(
    (modelId: string) => {
      setCurrentModel(modelId);

      if (currentSessionId) {
        setSessions((prev) => {
          const updated = prev.map((session) =>
            session.id === currentSessionId ? { ...session, modelId } : session,
          );
          debouncedSave(updated, currentSessionId, modelId);
          return updated;
        });
      } else if (!isAuthenticated) {
        debouncedSave(sessionsRef.current, null, modelId);
      }
    },
    [currentSessionId, isAuthenticated, debouncedSave],
  );

  useEffect(() => {
    const sessionModel = resolveSessionModelId(currentSession ?? undefined);
    if (sessionModel && sessionModel !== currentModel) {
      setCurrentModel(sessionModel);
    }
  }, [currentModel, currentSession, currentSessionId]);

  // 设置指定会话的加载状态
  const setSessionLoading = useCallback(
    (sessionId: string, loading: boolean) => {
      setSessions((prev) => {
        const prevSessions = Array.isArray(prev) ? prev : [];
        // 加载态不 bump updatedAt
        const updated = prevSessions.map((session) =>
          session.id === sessionId ? { ...session, isLoading: loading } : session,
        );
        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  // 停止指定会话的生成，并持久化部分界面及停止状态。
  const stopGeneration = useCallback(
    (sessionId: string) => {
      const abortController = abortControllersRef.current.get(sessionId);
      abortController?.abort();
      if (!abortController && runtime) {
        const run = sessions
          .find((s) => s.id === sessionId)
          ?.messages.slice()
          .reverse()
          .find((m) => m.runStatus === 'running' && m.runId);
        if (run?.runId) void runtime.port.cancel({ runId: run.runId }).catch(console.error);
      }
      clearSessionGeneratingState(sessionId, { appendStoppedMark: true });
      setSessionLoading(sessionId, false);
    },
    [clearSessionGeneratingState, runtime, sessions, setSessionLoading],
  );

  // 从持久化存储加载数据（仅在游客模式下）
  const loadFromStorage = useCallback(() => {
    // 如果用户已登录，不从本地持久化加载
    if (isAuthenticated) {
      return;
    }

    const activeChatStorage = chatStorageRef.current;
    const activeStorageKeys = storageKeysRef.current;

    try {
      const savedSessions = activeChatStorage.getItem(activeStorageKeys.CHAT_SESSIONS);
      const savedCurrentId = activeChatStorage.getItem(activeStorageKeys.CURRENT_SESSION_ID);
      const savedModel = activeChatStorage.getItem(activeStorageKeys.CURRENT_MODEL);
      const savedAdvanced = activeChatStorage.getItem(activeStorageKeys.ADVANCED_SETTINGS);

      // 恢复模型选择（忽略已下线的 CLI Agent 模型 id）
      if (savedModel && !savedModel.startsWith('cli:')) {
        setCurrentModel((prev) => (prev === savedModel ? prev : savedModel));
      }

      // 恢复高级设置（含 RAG）
      if (savedAdvanced) {
        try {
          const parsed = JSON.parse(savedAdvanced) as {
            temperature?: number;
            topP?: number;
            systemPrompt?: string;
            kbEnabled?: boolean;
            kbCollectionId?: string;
            agentMode?: EAgentMode;
          };
          const clamp = (v: number) => Math.min(1.0, Math.max(0.1, v));
          const round1 = (v: number) => Math.round(v * 10) / 10;
          if (typeof parsed.temperature === 'number') {
            const nextTemperature = round1(clamp(parsed.temperature));
            setTemperature((prev) => (prev === nextTemperature ? prev : nextTemperature));
          }
          if (typeof parsed.topP === 'number') {
            const nextTopP = round1(clamp(parsed.topP));
            setTopP((prev) => (prev === nextTopP ? prev : nextTopP));
          }
          if (typeof parsed.systemPrompt === 'string') {
            const nextSystemPrompt = parsed.systemPrompt.trim() === '' ? '' : parsed.systemPrompt;
            setSystemPrompt((prev) => (prev === nextSystemPrompt ? prev : nextSystemPrompt));
          }
          if (typeof parsed.kbEnabled === 'boolean') {
            setKbEnabled((prev) => (prev === parsed.kbEnabled ? prev : parsed.kbEnabled!));
          }
          if (typeof parsed.kbCollectionId === 'string') {
            setKbCollectionId((prev) =>
              prev === parsed.kbCollectionId ? prev : parsed.kbCollectionId,
            );
          }
          if (
            parsed.agentMode === 'ask' ||
            parsed.agentMode === 'plan' ||
            (parsed.agentMode === 'ui' && viewGeneration)
          ) {
            setAgentMode((prev) => (prev === parsed.agentMode ? prev : parsed.agentMode!));
          }
        } catch {}
      }

      if (savedSessions) {
        const parsedSessions: IChatSession[] = JSON.parse(savedSessions).map(
          (
            session: IChatSession & {
              cliAgentSessionId?: string;
              cliAgentType?: string;
            },
          ) => {
            // 清除历史 CLI Agent 残留字段
            const { cliAgentSessionId: _cliSid, cliAgentType: _cliType, ...rest } = session;
            return {
              ...rest,
              isLoading: false,
              messages: (rest.messages ?? [])
                .filter(
                  (m) =>
                    !(
                      m.isLoading &&
                      !m.generatedView &&
                      !m.runId &&
                      !m.content?.trim() &&
                      !m.thinkingContent?.trim()
                    ),
                )
                .map((m) =>
                  m.isLoading
                    ? {
                        ...m,
                        isLoading: false,
                        generatedView: m.generatedView
                          ? { ...m.generatedView, status: 'stopped' }
                          : undefined,
                      }
                    : m,
                ),
            };
          },
        );
        const pinnedSessionId = bootstrapSessionIdRef.current;
        const withBootstrap = mergeBootstrapSession(
          parsedSessions,
          pinnedSessionId,
          bootstrapSessionTitleRef.current,
        );
        const parsedSessionsJson = JSON.stringify(withBootstrap);
        setSessions((prev) => {
          if (JSON.stringify(prev) === parsedSessionsJson) {
            return prev;
          }
          return withBootstrap;
        });

        // 恢复当前会话：弹窗 bootstrap 优先于侧栏持久化的 CURRENT_SESSION_ID
        let nextCurrentSessionId: string | null = null;
        if (pinnedSessionId && withBootstrap.some((s) => s.id === pinnedSessionId)) {
          nextCurrentSessionId = pinnedSessionId;
        } else if (savedCurrentId && withBootstrap.find((s) => s.id === savedCurrentId)) {
          nextCurrentSessionId = savedCurrentId;
        } else if (withBootstrap.length > 0) {
          const latestSession = [...withBootstrap].sort((a, b) => b.updatedAt - a.updatedAt)[0];
          nextCurrentSessionId = latestSession.id;
        }
        if (nextCurrentSessionId) {
          setCurrentSessionId((prev) =>
            prev === nextCurrentSessionId ? prev : nextCurrentSessionId,
          );
        }
      } else {
        // 无历史时仍注入 bootstrap 空会话（仅内存）
        const pinnedSessionId = bootstrapSessionIdRef.current;
        if (pinnedSessionId) {
          const withBootstrap = mergeBootstrapSession(
            [],
            pinnedSessionId,
            bootstrapSessionTitleRef.current,
          );
          setSessions(withBootstrap);
          setCurrentSessionId(pinnedSessionId);
        }
      }
    } catch (error) {
      console.error('加载会话数据失败:', error);
    }
  }, [isAuthenticated]);

  // 持久化高级设置（含 RAG 设置，仅游客模式；须等初次 loadFromStorage 完成后再写入）
  useEffect(() => {
    if (isAuthenticated || !hasLoadedFromStorageRef.current) {
      return;
    }
    const payload = JSON.stringify({
      temperature,
      topP,
      systemPrompt,
      kbEnabled,
      kbCollectionId,
      agentMode,
    });
    try {
      chatStorage.setItem(storageKeys.ADVANCED_SETTINGS, payload);
    } catch {}
  }, [
    chatStorage,
    isAuthenticated,
    storageKeys,
    temperature,
    topP,
    systemPrompt,
    kbEnabled,
    kbCollectionId,
    agentMode,
  ]);

  // 创建新会话
  const createNewSession = useCallback((): IChatSession => {
    const newSession: IChatSession = {
      id: generateId(),
      title: '新对话',
      messages: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
      modelId: currentModel || defaultModel || undefined,
    };

    console.log('🎯 创建新会话', {
      sessionId: newSession.id,
      title: newSession.title,
      timestamp: new Date(newSession.createdAt).toLocaleString(),
    });

    setSessions((prev) => {
      // 确保 prev 是一个数组，防止 "prev is not iterable" 错误
      const prevSessions = Array.isArray(prev) ? prev : [];
      const updated = [newSession, ...prevSessions];
      debouncedSave(updated, newSession.id);
      return updated;
    });

    setCurrentSessionId(newSession.id);
    return newSession;
  }, [currentModel, debouncedSave, defaultModel]);

  /** 在指定项目下创建并选中会话 */
  const createSessionInProject = useCallback(
    (projectId: string): IChatSession => {
      const trimmedProjectId = projectId.trim();
      const newSession: IChatSession = {
        id: generateId(),
        title: '新对话',
        messages: [],
        createdAt: Date.now(),
        updatedAt: Date.now(),
        projectId: trimmedProjectId || undefined,
        modelId: currentModel || defaultModel || undefined,
      };

      setSessions((prev) => {
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = [newSession, ...prevSessions];
        debouncedSave(updated, newSession.id);
        return updated;
      });

      setCurrentSessionId(newSession.id);
      return newSession;
    },
    [currentModel, debouncedSave, defaultModel],
  );

  /** 删除某项目下全部会话 */
  const deleteSessionsByProjectId = useCallback(
    (projectId: string) => {
      const targetId = projectId.trim();
      if (!targetId) {
        return;
      }
      if (pendingProjectIdRef.current === targetId) setPendingProjectId(null);

      const prevSessions = Array.isArray(sessions) ? sessions : [];
      const removedIds = prevSessions
        .filter((session) => session.projectId === targetId)
        .map((session) => session.id);
      for (const sessionId of removedIds) {
        if (isSessionGenerating(sessionId)) {
          stopGeneration(sessionId);
        }
      }

      setSessions((prev) => {
        const list = Array.isArray(prev) ? prev : [];
        const updated = list.filter((session) => session.projectId !== targetId);
        const currentRemoved = currentSessionId ? removedIds.includes(currentSessionId) : false;
        const newCurrentId = currentRemoved
          ? updated.length > 0
            ? updated[0].id
            : null
          : currentSessionId;
        if (currentRemoved) {
          setCurrentSessionId(newCurrentId);
        }
        debouncedSave(updated, newCurrentId);
        return updated;
      });

      if (isAuthenticated) {
        for (const sessionId of removedIds) {
          void chatSync.deleteSession(sessionId);
        }
      }
    },
    [
      chatSync,
      currentSessionId,
      debouncedSave,
      isAuthenticated,
      isSessionGenerating,
      sessions,
      stopGeneration,
      setPendingProjectId,
    ],
  );

  /** 将缺少 projectId 的会话归入默认项目 */
  const assignMissingProjectIds = useCallback(
    (defaultProjectId: string) => {
      const fallbackId = defaultProjectId.trim();
      if (!fallbackId) {
        return;
      }
      setSessions((prev) => {
        const prevSessions = Array.isArray(prev) ? prev : [];
        let changed = false;
        const updated = prevSessions.map((session) => {
          if (session.projectId) {
            return session;
          }
          changed = true;
          return { ...session, projectId: fallbackId };
        });
        if (!changed) {
          return prevSessions;
        }
        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  // 切换到指定会话
  const switchToSession = useCallback(
    (sessionId: string) => {
      setPendingProjectId(null);
      const targetSession = sessions.find((s) => s.id === sessionId);
      if (targetSession) {
        const sessionModel = resolveSessionModelId(targetSession);
        if (sessionModel) setCurrentModel(sessionModel);
        setCurrentSessionId(sessionId);
        debouncedSave(sessions, sessionId);
        return;
      }

      // bootstrap 会话可能尚未落库，仅在内存中创建并选中
      const pinnedId = bootstrapSessionIdRef.current;
      if (pinnedId && sessionId === pinnedId) {
        const bootstrapSession = createBootstrapSession(pinnedId, bootstrapSessionTitleRef.current);
        setSessions((prev) => {
          const prevSessions = Array.isArray(prev) ? prev : [];
          if (prevSessions.some((session) => session.id === pinnedId)) {
            return prevSessions;
          }
          return [bootstrapSession, ...prevSessions];
        });
        setCurrentSessionId(sessionId);
        return;
      }

      // 会话可能由弹窗（如 SKILL 对话）直接写入持久化，内存中尚未加载
      if (isAuthenticated) {
        return;
      }
      try {
        const savedSessions = chatStorage.getItem(storageKeys.CHAT_SESSIONS);
        if (!savedSessions) {
          return;
        }
        const parsedSessions: IChatSession[] = JSON.parse(savedSessions).map(
          (session: IChatSession) => ({
            ...session,
            isLoading: false,
            messages: (session.messages ?? [])
              .filter(
                (m) =>
                  !(
                    !m.generatedView &&
                    !m.runId &&
                    m.isLoading &&
                    !m.content?.trim() &&
                    !m.thinkingContent?.trim()
                  ),
              )
              .map((m) =>
                m.isLoading
                  ? {
                      ...m,
                      isLoading: false,
                      generatedView: m.generatedView
                        ? { ...m.generatedView, status: 'stopped' }
                        : undefined,
                    }
                  : m,
              ),
          }),
        );
        if (!parsedSessions.some((session) => session.id === sessionId)) {
          return;
        }
        setSessions(parsedSessions);
        setCurrentSessionId(sessionId);
        debouncedSave(parsedSessions, sessionId);
      } catch (error) {
        console.error('切换外部会话失败:', error);
      }
    },
    [chatStorage, debouncedSave, isAuthenticated, sessions, storageKeys],
  );

  // 删除会话
  const deleteSession = useCallback(
    (sessionId: string) => {
      setSessions((prev) => {
        // 确保 prev 是一个数组，防止 "prev is not iterable" 错误
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = prevSessions.filter((s) => s.id !== sessionId);

        // 如果删除的是当前会话，需要切换到其他会话
        if (sessionId === currentSessionId) {
          const newCurrentId = updated.length > 0 ? updated[0].id : null;
          setCurrentSessionId(newCurrentId);
          debouncedSave(updated, newCurrentId);
        } else {
          debouncedSave(updated, currentSessionId);
        }

        return updated;
      });

      // 如果用户已登录，同时删除云端数据
      if (isAuthenticated) {
        void chatSync.deleteSession(sessionId);
      }
    },
    [currentSessionId, debouncedSave, isAuthenticated, chatSync],
  );

  const clearSession = useCallback(
    async (sessionId: string) => {
      const session = sessionsRef.current.find((item) => item.id === sessionId);
      if (!session || clearingSessionsRef.current.has(sessionId)) return;
      if (session.isLoading || session.messages.some((item) => item.isLoading))
        throw new Error('当前会话正在生成，请先停止生成后再清除上下文');
      if (runtime && !runtime.port.clearSession) throw new Error('当前运行时不支持清除上下文');
      clearingSessionsRef.current.add(sessionId);
      try {
        if (isAuthenticated) await chatSyncAdapter?.deleteSession(sessionId);
        await runtime?.port.clearSession?.(sessionId);
        contextVersionsRef.current.set(
          sessionId,
          (contextVersionsRef.current.get(sessionId) ?? 0) + 1,
        );
        for (const [runId, target] of recoverTargets.current) {
          if (target.sessionId !== sessionId) continue;
          recoverTargets.current.delete(runId);
          recoveredRunIds.current.add(runId);
        }
        setSessions((prev) => {
          const updated = prev.map((item) =>
            item.id === sessionId
              ? {
                  ...item,
                  messages: [],
                  noteSnapshots: undefined,
                  isLoading: false,
                  updatedAt: Date.now(),
                }
              : item,
          );
          debouncedSave(updated, currentSessionId, undefined, true);
          return updated;
        });
      } finally {
        clearingSessionsRef.current.delete(sessionId);
      }
    },
    [chatSyncAdapter, currentSessionId, debouncedSave, isAuthenticated, runtime],
  );

  // 更新会话标题（自动标题不 bump updatedAt，避免切换历史时误重排）
  const updateSessionTitle = useCallback(
    (sessionId: string, title: string) => {
      setSessions((prev) => {
        // 确保 prev 是一个数组，防止 "prev is not iterable" 错误
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = prevSessions.map((session) =>
          session.id === sessionId ? { ...session, title } : session,
        );
        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  // 添加消息
  const addMessage = useCallback(
    (sessionId: string, messageData: Omit<IChatMessage, 'id' | 'timestamp'>) => {
      const newMessage: IChatMessage = {
        ...messageData,
        id: generateMessageId(),
        timestamp: Date.now(),
      };

      setSessions((prev) => {
        // 确保 prev 是一个数组，防止 "prev is not iterable" 错误
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = prevSessions.map((session) => {
          if (session.id === sessionId) {
            const updatedMessages = [...session.messages, newMessage];
            return {
              ...session,
              messages: updatedMessages,
              updatedAt: Date.now(),
            };
          }
          return session;
        });
        debouncedSave(updated, currentSessionId);
        return updated;
      });

      // 如果用户已登录，同时保存到云端
      if (isAuthenticated && !messageData.isLoading) {
        // 不在这里保存消息，避免重复保存
        // 用户消息在sendMessage中保存，AI消息在流式完成后保存
      }

      return newMessage;
    },
    [currentSessionId, debouncedSave, isAuthenticated, chatSync],
  );

  // 更新消息（流式 token 不 bump updatedAt，避免切走后侧栏持续重排）
  const updateMessage = useCallback(
    (sessionId: string, messageId: string, updates: Partial<IChatMessage>) => {
      setSessions((prev) => {
        // 确保 prev 是一个数组，防止 "prev is not iterable" 错误
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = prevSessions.map((session) => {
          if (session.id === sessionId) {
            const updatedMessages = session.messages.map((msg) =>
              msg.id === messageId ? { ...msg, ...updates } : msg,
            );
            return {
              ...session,
              messages: updatedMessages,
            };
          }
          return session;
        });
        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  // 发送消息并获取AI回复（流式）
  const sendMessage = useCallback(
    async (
      content: string,
      attachmentsMeta?: IChatAttachmentMeta[],
      options?: {
        displayContent?: string;
        sourceRefs?: import('../types/source').IChatSourceRef[];
        retry?: {
          userMessageId: string;
          assistantMessageId: string;
        };
        invocation?: ISlashInvocation;
        invocations?: ISlashInvocation[];
        requestSnapshot?: IChatRequestSnapshot;
        runtimeCommand?: RuntimeCommand;
        continuationFromMessageId?: string;
      },
    ) => {
      const isRetry = Boolean(options?.retry);
      const replaySnapshot = options?.requestSnapshot;
      const requestMode = replaySnapshot?.agentMode ?? agentModeRef.current;
      const previousMessages =
        sessions.find((session) => session.id === currentSessionId)?.messages ?? [];
      const retryIndex = options?.retry
        ? previousMessages.findIndex((message) => message.id === options.retry!.userMessageId)
        : undefined;
      const continuation = continuationContext(
        previousMessages.slice(0, retryIndex),
        replaySnapshot || options?.runtimeCommand ? '' : content,
        replaySnapshot ? undefined : options?.continuationFromMessageId,
      );
      let resolvedInvocations =
        options?.invocations ??
        (options?.invocation
          ? [options.invocation]
          : findSlashInvocationTokens(options?.displayContent ?? content).map(
              (match) => match.invocation,
            ));
      const explicitResource =
        resolvedInvocations.length > 0 ||
        /^\/[\p{L}][\p{L}\p{N}_:-]*(?:\s|$)/u.test(content.trim());
      const resumedTask =
        !replaySnapshot && !options?.runtimeCommand && !explicitResource
          ? continuation.task
          : undefined;
      if (resumedTask)
        resolvedInvocations = (continuation.invocations ?? []).map((invocation) => ({
          ...invocation,
          token: invocation.token || buildSlashInvocationToken(invocation),
        }));
      // 显式技能/命令需要资源与工具能力；界面模式不能替换它们的执行与输出契约。
      const hasResourceRequest =
        resolvedInvocations.length > 0 ||
        Boolean(resumedTask && continuation.command) ||
        Boolean(runtime && /^\/[\p{L}][\p{L}\p{N}_:-]*(?:\s|$)/u.test(content.trim()));
      const isViewGeneration =
        requestMode === 'ui' && !options?.runtimeCommand && !hasResourceRequest;
      const contextVersion = currentSessionId
        ? (contextVersionsRef.current.get(currentSessionId) ?? 0)
        : 0;
      const contextChanged = () =>
        Boolean(
          currentSessionId &&
          (clearingSessionsRef.current.has(currentSessionId) ||
            (contextVersionsRef.current.get(currentSessionId) ?? 0) !== contextVersion),
        );
      if (isViewGeneration && !viewGeneration) return false;
      const sourceRefs =
        replaySnapshot?.sourceRefs ??
        (options?.sourceRefs?.length
          ? options.sourceRefs
          : isViewGeneration || resumedTask
            ? latestConversationSources(continuation.history)
            : []);
      if (
        (!content.trim() && sourceRefs.length === 0) ||
        isAILoading ||
        (currentSessionId && clearingSessionsRef.current.has(currentSessionId))
      ) {
        return false;
      }

      let apiContent = replaySnapshot?.apiContent ?? content;
      if (resumedTask) {
        const tokens = resolvedInvocations.map(
          (invocation) => invocation.token || invocation.command,
        );
        apiContent = [
          tokens.length ? tokens.join(' ') : continuation.command,
          `继续此前用户任务：${slashTokensToPlainText(resumedTask.content)}`,
          `本次要求：${content}`,
          '使用本会话已提供的附件继续处理；不要因本条消息未重新上传而要求重复选择原文件。',
        ]
          .filter(Boolean)
          .join('\n\n');
      }
      let displayContent = (options?.displayContent ?? content).trim();
      if (beforeSubmitPrompt && !replaySnapshot && !options?.runtimeCommand && !isViewGeneration) {
        try {
          const gate = await beforeSubmitPrompt({
            content: apiContent,
            displayContent,
            modelId: currentModel || defaultModel || '',
            workspacePaths: workspace?.paths ?? [],
            invocation: resolvedInvocations[0],
            invocations: resolvedInvocations,
          });
          if (gate.action === 'deny') {
            return false;
          }
          if (typeof gate.content === 'string') {
            apiContent = gate.content;
          }
          if (typeof gate.displayContent === 'string') {
            displayContent = gate.displayContent.trim();
          }
          resolvedInvocations =
            gate.invocations ?? (gate.invocation ? [gate.invocation] : resolvedInvocations);
        } catch (error) {
          console.error('beforeSubmitPrompt failed:', error);
          return false;
        }
      }

      // Harness 在宿主展开行内资源；直接模型调用才在此移除内部 token。
      if (!runtime) apiContent = slashTokensToPlainText(apiContent);

      if (!apiContent.trim() && !displayContent.trim() && sourceRefs.length === 0) {
        return false;
      }

      const requestSnapshot: IChatRequestSnapshot = replaySnapshot ?? {
        continuationOf: resumedTask?.id,
        apiContent,
        modelId: currentModel || defaultModel || '',
        temperature: temperatureRef.current,
        topP: topPRef.current,
        systemPrompt: systemPromptRef.current,
        kbEnabled: kbEnabledRef.current,
        kbCollectionId: kbCollectionIdRef.current,
        agentMode: requestMode === 'ui' && !isViewGeneration ? 'ask' : requestMode,
        viewRequested:
          requestMode === 'ui' && hasResourceRequest && Boolean(viewGeneration?.projectRuntimeView),
        permissionMode,
        runtimeCommand: options?.runtimeCommand,
        harnessAgentId: runtime?.getAgentId(),
        sourceRefs,
        createdAt: Date.now(),
      };

      if (!replaySnapshot && requestSnapshot.viewRequested && viewGeneration?.runtimePrompt) {
        requestSnapshot.systemPrompt = [requestSnapshot.systemPrompt, viewGeneration.runtimePrompt]
          .filter(Boolean)
          .join('\n\n');
      }

      let resolvedSources: Awaited<ReturnType<typeof loadChatSources>> = [];
      if (requestSnapshot.sourceRefs?.length) {
        try {
          resolvedSources = await loadChatSources(requestSnapshot.sourceRefs);
        } catch (error) {
          console.error('loadChatSources failed:', error);
          return false;
        }
      }

      if (contextChanged()) return false;

      let selectedProjectId = sessions.find((s) => s.id === currentSessionId)?.projectId;
      let activeSessionId = currentSessionId;
      let createdSessionNow = false;
      if (!activeSessionId) {
        const draftProjectId = pendingProjectIdRef.current?.trim() || undefined;
        selectedProjectId = draftProjectId;
        setPendingProjectId(null);
        const draftSession: IChatSession = {
          id: generateId(),
          title: '新对话',
          messages: [],
          createdAt: Date.now(),
          updatedAt: Date.now(),
          projectId: draftProjectId,
          permissionMode,
          modelId: requestSnapshot.modelId,
        };
        setSessions((prev) => {
          const prevSessions = Array.isArray(prev) ? prev : [];
          const updated = [draftSession, ...prevSessions];
          debouncedSave(updated, draftSession.id);
          return updated;
        });
        setCurrentSessionId(draftSession.id);
        activeSessionId = draftSession.id;
        createdSessionNow = true;
      }

      // 确保 bootstrap 会话已在内存中（延后落库场景）
      const pinnedId = bootstrapSessionIdRef.current;
      if (
        pinnedId &&
        activeSessionId === pinnedId &&
        !sessions.some((session) => session.id === pinnedId)
      ) {
        const bootstrapSession = createBootstrapSession(pinnedId, bootstrapSessionTitleRef.current);
        setSessions((prev) => {
          const prevSessions = Array.isArray(prev) ? prev : [];
          if (prevSessions.some((session) => session.id === pinnedId)) {
            return prevSessions;
          }
          return [bootstrapSession, ...prevSessions];
        });
      }

      let sessionForSnapshots = sessions.find((s) => s.id === activeSessionId);
      let activeSnapshots: Record<string, INoteSnapshot> = sessionForSnapshots?.noteSnapshots ?? {};

      if ((!runtime || isViewGeneration) && noteReferences?.readContent) {
        const historyUserMessages = (sessionForSnapshots?.messages ?? []).filter(
          (m) => m.role === 'user' && m.content.trim(),
        );
        activeSnapshots = await collectAndEnsureSnapshots(
          historyUserMessages,
          displayContent,
          activeSnapshots,
          noteReferences.readContent,
        );
        if (contextChanged()) return false;
        if (Object.keys(activeSnapshots).length > 0 || sessionForSnapshots?.noteSnapshots) {
          updateSessionMeta(activeSessionId, { noteSnapshots: activeSnapshots });
        }
      }

      if (!isRetry) {
        addMessage(activeSessionId, {
          role: 'user',
          content: displayContent,
          attachments: attachmentsMeta,
          invocation: resolvedInvocations[0],
          invocations: resolvedInvocations.length > 0 ? resolvedInvocations : undefined,
          requestSnapshot,
        });
      }

      // 如果是会话的第一条用户消息，更新会话标题
      const session = sessions.find((s) => s.id === activeSessionId);
      const isFirstUserMessage =
        !isRetry &&
        (createdSessionNow ||
          Boolean(session && session.messages.filter((m) => m.role === 'user').length === 0));

      // 构造云端保存内容：对用户消息用包装格式保留附件元信息（不保存大段文本）
      const buildCloudContent = (
        role: 'user' | 'assistant',
        display: string,
        atts?: IChatAttachmentMeta[],
      ): string => {
        if (role !== 'user') return display;
        try {
          return JSON.stringify({
            __type: 'chatstudio.msg',
            v: 1,
            role,
            display,
            attachments: Array.isArray(atts) ? atts : [],
          });
        } catch {
          return display;
        }
      };

      if (isFirstUserMessage) {
        const bootstrapTitle = bootstrapSessionTitleRef.current?.trim();
        const newTitle =
          activeSessionId === bootstrapSessionIdRef.current && bootstrapTitle
            ? bootstrapTitle
            : generateSessionTitle(
                slashTokensToPlainText(displayContent) ||
                  resolvedInvocations[0]?.label ||
                  resolvedInvocations[0]?.command ||
                  apiContent,
              );
        updateSessionTitle(activeSessionId, newTitle);

        // 如果用户已登录，同时保存标题到云端
        if (isAuthenticated) {
          try {
            await chatSync.saveMessage(
              activeSessionId,
              'user',
              buildCloudContent('user', displayContent, attachmentsMeta),
              newTitle,
            );
            console.log('用户消息和标题已保存到云端');
          } catch (error) {
            console.error('保存用户消息到云端失败:', error);
            // 不影响用户体验，消息已在本地保存
          }
        }
      } else if (!isRetry) {
        // 不是第一条消息，正常保存
        if (isAuthenticated) {
          try {
            await chatSync.saveMessage(
              activeSessionId,
              'user',
              buildCloudContent('user', displayContent, attachmentsMeta),
            );
            console.log('用户消息已保存到云端');
          } catch (error) {
            console.error('保存用户消息到云端失败:', error);
            // 不影响用户体验，消息已在本地保存
          }
        }
      }

      if (contextChanged()) return false;

      let loadingMessage: IChatMessage;
      if (isRetry && options?.retry) {
        updateMessage(activeSessionId, options.retry.assistantMessageId, {
          content: '',
          thinkingContent: undefined,
          stats: undefined,
          generatedView: undefined,
          requestSnapshot,
          isLoading: true,
          isError: false,
        });
        loadingMessage = {
          id: options.retry.assistantMessageId,
          role: 'assistant',
          content: '',
          timestamp: Date.now(),
          isLoading: true,
        };
      } else {
        // 添加AI加载消息
        loadingMessage = addMessage(activeSessionId, {
          role: 'assistant',
          content: '',
          isLoading: true,
          requestSnapshot,
        });
      }

      // 设置当前会话的加载状态
      setSessionLoading(activeSessionId, true);

      // 创建AbortController用于中断请求
      const abortController = new AbortController();
      abortControllersRef.current.set(activeSessionId, abortController);
      const streamToken = Symbol('stream');
      streamTokensRef.current.set(activeSessionId, streamToken);
      const isStreamActive = () => streamTokensRef.current.get(activeSessionId) === streamToken;
      let latestGeneratedView: IChatGeneratedView | undefined;
      const historyEnd = options?.retry
        ? session?.messages.findIndex((m) => m.id === options.retry!.userMessageId)
        : undefined;
      const viewSourceRefs = [
        ...new Map(
          [
            ...(session?.messages ?? [])
              .slice(0, historyEnd)
              .flatMap((message) =>
                withArtifactSources(
                  [
                    ...(message.requestSnapshot?.sourceRefs ?? []),
                    ...(message.generatedView?.sourceRefs ?? []),
                  ],
                  message.runtimeEvents,
                ),
              ),
            ...(requestSnapshot.sourceRefs ?? []),
          ].map((ref) => [ref.sourceId, ref]),
        ).values(),
      ];
      const runtimeView = (
        projection: Pick<RunProjection, 'content' | 'status' | 'error' | 'events'>,
      ) => {
        if (!requestSnapshot.viewRequested) return undefined;
        const view =
          viewGeneration?.projectRuntimeView?.(
            projection.content,
            projection.status === 'running',
          ) ??
          (projection.status === 'failed' || projection.status === 'cancelled'
            ? latestGeneratedView
            : undefined);
        if (!view) return undefined;
        latestGeneratedView = {
          ...view,
          sourceRefs: withArtifactSources(viewSourceRefs, projection.events),
        };
        if (projection.status === 'cancelled') latestGeneratedView.status = 'stopped';
        if (projection.status === 'failed') {
          latestGeneratedView.status = 'error';
          latestGeneratedView.errorMessage = projection.error ?? 'Harness 执行失败';
        }
        return latestGeneratedView;
      };

      try {
        if (isViewGeneration && viewGeneration) {
          // 重试只读取该轮之前的历史；每次生成只写当前助手消息。
          const historyEnd = options?.retry
            ? session?.messages.findIndex((m) => m.id === options.retry!.userMessageId)
            : undefined;
          const history = (session?.messages ?? []).slice(0, historyEnd);
          const currentView = [...history]
            .reverse()
            .find((m) => m.generatedView?.status === 'complete')?.generatedView;
          const result = await viewGeneration.generate(
            {
              instruction: toApiUserContent(apiContent.trim() || displayContent, activeSnapshots),
              history: history
                .filter(
                  (m) =>
                    !m.isLoading && !m.isError && hasApiMessageContent(m) && m.role !== 'system',
                )
                .map((m) => ({
                  role: m.role,
                  content:
                    m.role === 'user' ? toHistoricalApiUserContent(m, activeSnapshots) : m.content,
                })),
              currentView,
              sources: resolvedSources,
              modelId: requestSnapshot.modelId,
              temperature: requestSnapshot.temperature,
              topP: requestSnapshot.topP,
              signal: abortController.signal,
            },
            (view) => {
              if (!isStreamActive()) return;
              latestGeneratedView = view;
              updateMessage(activeSessionId!, loadingMessage.id, {
                generatedView: view,
                content: view.content,
                isLoading: true,
              });
            },
          );
          if (!isStreamActive()) return true;
          updateMessage(activeSessionId, loadingMessage.id, {
            generatedView: result,
            content: result.content,
            isLoading: false,
            isError: false,
          });
          return true;
        }

        // 准备发送给AI的消息历史
        let chatMessages: IChatStreamMessage[] = [];
        if (isRetry && options?.retry && session) {
          const userIdx = session.messages.findIndex((m) => m.id === options.retry!.userMessageId);
          if (userIdx >= 0) {
            chatMessages = session.messages
              .slice(0, userIdx + 1)
              .filter((m) => !m.isLoading && hasApiMessageContent(m) && m.role !== 'system')
              .map((m) => ({
                role: m.role,
                content:
                  m.role === 'user' ? toHistoricalApiUserContent(m, activeSnapshots) : m.content,
              }));
          }
        } else {
          chatMessages =
            session?.messages
              .filter((m) => !m.isLoading && hasApiMessageContent(m) && m.role !== 'system')
              .map((m) => ({
                role: m.role,
                content:
                  m.role === 'user' ? toHistoricalApiUserContent(m, activeSnapshots) : m.content,
              })) || [];

          // 添加当前用户消息
          chatMessages.push({
            role: 'user',
            content: toApiUserContent(apiContent.trim() || displayContent, activeSnapshots),
          });
        }

        const hasNoteContext =
          Object.keys(activeSnapshots).length > 0 ||
          chatMessages.some(
            (message) =>
              message.role === 'user' &&
              (message.content.includes('--- 笔记:') ||
                message.content.includes('--- 工作区文件:')),
          );
        if (hasNoteContext && noteReferences?.systemHint) {
          chatMessages = [{ role: 'system', content: noteReferences.systemHint }, ...chatMessages];
        }

        if (runtime) {
          const runtimeStartedAt = Date.now();
          const context = runtime.getResourceContext(selectedProjectId);
          const turnId = crypto.randomUUID();
          const result = await executeRuntimeTurn(
            runtime.port,
            {
              ...context,
              sessionId: activeSessionId,
              turnId,
              idempotencyKey: turnId,
              modelProfileId: requestSnapshot.modelId,
              agentId: requestSnapshot.harnessAgentId ?? runtime.getAgentId(),
              permissionMode,
              command: requestSnapshot.runtimeCommand,
              modeId: requestSnapshot.agentMode === 'plan' ? 'plan' : 'ask',
              rawIntent: slashTokensToPlainText(displayContent) || apiContent,
              displayInput: displayContent,
              apiInput: apiContent,
              invocations: resolvedInvocations,
              sourceRefs: requestSnapshot.sourceRefs ?? [],
              systemPrompt: [
                requestSnapshot.systemPrompt,
                requestSnapshot.viewRequested && viewSourceRefs.length
                  ? `可用于 FilePreview 的本会话附件清单：${JSON.stringify(viewSourceRefs.map(({ sourceId, name }) => ({ sourceId, name })))}`
                  : '',
              ]
                .filter(Boolean)
                .join('\n\n'),
              kbEnabled: requestSnapshot.kbEnabled,
              kbCollectionId: requestSnapshot.kbCollectionId,
              temperature: requestSnapshot.temperature,
              topP: requestSnapshot.topP,
              history: chatMessages.filter((m) => typeof m.content === 'string') as Array<{
                role: 'user' | 'assistant' | 'system';
                content: string;
              }>,
            },
            abortController.signal,
            (projection) => {
              if (!isStreamActive()) return;
              const usage = normalizeChatUsage(projection.usage);
              const projectedView = runtimeView(projection);
              updateMessage(activeSessionId!, loadingMessage.id, {
                runId: projection.runId,
                runStatus: projection.status,
                runtimeEvents: projection.events,
                contextUsage: projection.contextUsage,
                goal: projection.goal,
                content: projection.content,
                generatedView: projectedView,
                thinkingContent: projection.thinking || undefined,
                isLoading: projection.status === 'running',
                isError: projection.status === 'failed' || projectedView?.status === 'error',
                stats: {
                  model: requestSnapshot.modelId,
                  responseTime:
                    projection.status === 'running'
                      ? ''
                      : formatResponseTime(Date.now() - runtimeStartedAt),
                  ...usage,
                  citations: projection.citations,
                },
              });
            },
          );
          if (!isStreamActive()) return true;
          const finalView = runtimeView(result);
          // Always settle stats from the returned projection. This does not rely on the renderer
          // receiving a separate terminal event callback and guarantees model | time | tokens.
          updateMessage(activeSessionId, loadingMessage.id, {
            runId: result.runId,
            runStatus: result.status,
            runtimeEvents: result.events,
            contextUsage: result.contextUsage,
            goal: result.goal,
            content: result.content,
            generatedView: finalView,
            thinkingContent: result.thinking || undefined,
            isLoading: false,
            isError: result.status === 'failed' || finalView?.status === 'error',
            stats: {
              model: requestSnapshot.modelId,
              responseTime: formatResponseTime(Date.now() - runtimeStartedAt),
              ...normalizeChatUsage(result.usage),
              citations: result.citations,
            },
          });
          if (result.status === 'failed' && !result.content)
            updateMessage(activeSessionId, loadingMessage.id, {
              content: result.error ?? 'Harness 执行失败',
              isError: true,
            });
          if (result.status === 'completed' && isAuthenticated && result.content)
            await chatSync
              .saveMessage(activeSessionId, 'assistant', result.content)
              .catch(console.error);
          return true;
        }

        // 用于累积流式响应内容
        let accumulatedContent = '';
        let accumulatedThinking = '';
        // 标记是否发生错误，避免在错误后用空内容覆盖错误提示
        let errorOccurred = false;
        // 高频chunk合并相关变量
        let chunkBuffer = '';
        let chunkTimer: ReturnType<typeof setTimeout> | null = null;
        let thinkingChunkBuffer = '';
        let thinkingTimer: ReturnType<typeof setTimeout> | null = null;

        // 合并chunk更新的函数
        const flushChunkBuffer = () => {
          if (!isStreamActive()) {
            chunkBuffer = '';
            chunkTimer = null;
            return;
          }
          if (chunkBuffer) {
            accumulatedContent += chunkBuffer;
            updateMessage(activeSessionId, loadingMessage.id, {
              content: accumulatedContent,
              isLoading: true,
            });
            chunkBuffer = '';
          }
          chunkTimer = null;
        };

        const flushThinkingBuffer = () => {
          if (!isStreamActive()) {
            thinkingChunkBuffer = '';
            thinkingTimer = null;
            return;
          }
          if (thinkingChunkBuffer) {
            accumulatedThinking += thinkingChunkBuffer;
            updateMessage(activeSessionId, loadingMessage.id, {
              thinkingContent: accumulatedThinking,
              isLoading: true,
            });
            thinkingChunkBuffer = '';
          }
          thinkingTimer = null;
        };

        // Superpowers 工作流提示（plan 模式下注入）
        const superpowerParts: string[] = [];
        if (requestSnapshot.agentMode === 'plan' && superpowerPrompts?.workflow?.trim()) {
          superpowerParts.push(superpowerPrompts.workflow.trim());
        }
        if (requestSnapshot.systemPrompt.trim()) {
          superpowerParts.push(requestSnapshot.systemPrompt.trim());
        }
        const superpowerSystemPrompt = superpowerParts.join('\n\n');

        // 调用流式AI接口
        await callAIChatStream(
          chatMessages,
          // onChunk: 接收到数据块时的回调
          (chunk: string) => {
            if (!isStreamActive()) {
              return;
            }
            chunkBuffer += chunk;
            // 每15ms合并一次更新（兼顾实时性和性能）
            if (!chunkTimer) {
              chunkTimer = setTimeout(flushChunkBuffer, 33);
            }
          },
          // onError: 错误处理回调
          (error: string) => {
            if (!isStreamActive()) {
              return;
            }
            streamTokensRef.current.delete(activeSessionId);
            // 清除pending的chunk更新
            if (chunkTimer) {
              clearTimeout(chunkTimer);
              chunkTimer = null;
            }
            if (thinkingTimer) {
              clearTimeout(thinkingTimer);
              thinkingTimer = null;
            }
            // 确保最后一批chunk被更新
            if (chunkBuffer) {
              accumulatedContent += chunkBuffer;
              chunkBuffer = '';
            }
            if (thinkingChunkBuffer) {
              accumulatedThinking += thinkingChunkBuffer;
              thinkingChunkBuffer = '';
            }

            console.error('AI流式回复失败:', error);
            // 以一条 AI 消息的形式展示友好错误提示，保留在对话历史
            updateMessage(activeSessionId, loadingMessage.id, {
              content: error,
              isLoading: false,
              // 标记为错误消息，用于 UI 层识别（样式保持与普通 AI 消息一致）
              isError: true,
            });
            errorOccurred = true;
            setSessionLoading(activeSessionId, false);
            abortControllersRef.current.delete(activeSessionId);
          },
          // onStats: 接收到统计信息时的回调
          (stats) => {
            if (!isStreamActive()) {
              return;
            }
            if (chunkTimer) {
              clearTimeout(chunkTimer);
              chunkTimer = null;
            }
            if (thinkingTimer) {
              clearTimeout(thinkingTimer);
              thinkingTimer = null;
            }
            if (chunkBuffer) {
              accumulatedContent += chunkBuffer;
              chunkBuffer = '';
            }
            if (thinkingChunkBuffer) {
              accumulatedThinking += thinkingChunkBuffer;
              thinkingChunkBuffer = '';
            }
            updateMessage(activeSessionId, loadingMessage.id, {
              content: accumulatedContent,
              thinkingContent: accumulatedThinking || undefined,
              stats: stats,
            });
          },
          requestSnapshot.modelId,
          {
            temperature: requestSnapshot.temperature,
            top_p: requestSnapshot.topP,
            abortController,
            user_system_prompt: superpowerSystemPrompt,
            kb_enabled: isImageModel?.(requestSnapshot.modelId) ? false : requestSnapshot.kbEnabled,
            kb_collection_id: requestSnapshot.kbCollectionId,
            kb_top_k: 6,
            raw_user_query:
              slashTokensToPlainText(displayContent) ||
              resolvedInvocations[0]?.label ||
              resolvedInvocations[0]?.command ||
              '',
            referenceImages: resolvedSources
              .filter(
                (source) => source.encoding === 'base64' && source.mimeType.startsWith('image/'),
              )
              .map((source) => ({
                name: source.name,
                mimeType: source.mimeType,
                base64: source.content,
              })),
            attachment_sources: resolvedSources.filter((source) => source.encoding === 'utf8'),
            onThinking: (chunk: string) => {
              if (!isStreamActive()) {
                return;
              }
              thinkingChunkBuffer += chunk;
              if (!thinkingTimer) {
                thinkingTimer = setTimeout(flushThinkingBuffer, 33);
              }
            },
          },
        );

        // 流式传输完成，清除加载状态（仅在未发生错误时更新最终内容）
        if (!errorOccurred && isStreamActive()) {
          // 清除pending的chunk更新并确保最后一批chunk被更新
          if (chunkTimer) {
            clearTimeout(chunkTimer);
            chunkTimer = null;
          }
          if (thinkingTimer) {
            clearTimeout(thinkingTimer);
            thinkingTimer = null;
          }
          if (chunkBuffer) {
            accumulatedContent += chunkBuffer;
            chunkBuffer = '';
          }
          if (thinkingChunkBuffer) {
            accumulatedThinking += thinkingChunkBuffer;
            thinkingChunkBuffer = '';
          }

          updateMessage(activeSessionId, loadingMessage.id, {
            content: accumulatedContent,
            thinkingContent: accumulatedThinking || undefined,
            isLoading: false,
          });

          // AI回复完成后，保存到云端
          if (isAuthenticated && accumulatedContent.trim()) {
            try {
              await chatSync.saveMessage(activeSessionId, 'assistant', accumulatedContent);
              console.log('AI消息已保存到云端');
            } catch (error) {
              console.error('保存AI消息到云端失败:', error);
              // 不影响用户体验，消息已在本地保存
            }
          }
        }
      } catch (error) {
        if (!isStreamActive()) {
          return false;
        }
        console.error('AI回复失败:', error);

        // 更新错误消息（统一为友好提示）
        updateMessage(activeSessionId, loadingMessage.id, {
          generatedView: latestGeneratedView
            ? {
                ...latestGeneratedView,
                status: 'error',
                errorMessage: error instanceof Error ? error.message : '界面生成失败',
              }
            : undefined,
          content:
            runtime || isViewGeneration
              ? error instanceof Error
                ? error.message
                : 'Harness 启动失败'
              : '🤖 AI 服务暂时不可用，请稍后重试。',
          isLoading: false,
          isError: true,
        });
      } finally {
        // 清除当前会话的加载状态和AbortController
        if (isStreamActive()) {
          streamTokensRef.current.delete(activeSessionId);
          setSessionLoading(activeSessionId, false);
          abortControllersRef.current.delete(activeSessionId);
        }
      }
      return true;
    },
    [
      currentSessionId,
      isAILoading,
      sessions,
      permissionMode,
      addMessage,
      updateSessionTitle,
      updateMessage,
      updateSessionMeta,
      setSessionLoading,
      currentModel,
      defaultModel,
      isAuthenticated,
      chatSync,
      superpowerPrompts,
      workspace,
      noteReferences,
      beforeSubmitPrompt,
      callAIChatStream,
      viewGeneration,
      runtime,
      debouncedSave,
      isImageModel,
      loadChatSources,
    ],
  );

  // 删除用户消息（若其后紧跟助手回复则一并删除）
  const deleteUserMessage = useCallback(
    (userMessageId: string) => {
      if (!currentSessionId) {
        return;
      }

      setSessions((prev) => {
        const prevSessions = Array.isArray(prev) ? prev : [];
        const updated = prevSessions.map((session) => {
          if (session.id !== currentSessionId) {
            return session;
          }

          const userIdx = session.messages.findIndex((m) => m.id === userMessageId);
          if (userIdx < 0) {
            return session;
          }

          const idsToRemove = new Set<string>([userMessageId]);
          const nextMessage = session.messages[userIdx + 1];
          if (nextMessage?.role === 'assistant') {
            idsToRemove.add(nextMessage.id);
          }

          return {
            ...session,
            messages: session.messages.filter((m) => !idsToRemove.has(m.id)),
            updatedAt: Date.now(),
          };
        });

        debouncedSave(updated, currentSessionId);
        return updated;
      });
    },
    [currentSessionId, debouncedSave],
  );

  // 在原有问答记录上重试（不新增用户消息）
  const retryAssistantReply = useCallback(
    async (userMessageId: string, modelId?: string) => {
      if (isAILoading || !currentSessionId) {
        return;
      }

      const session = sessions.find((s) => s.id === currentSessionId);
      if (!session) {
        return;
      }

      const userIdx = session.messages.findIndex((m) => m.id === userMessageId);
      if (userIdx < 0) {
        return;
      }

      const userMessage = session.messages[userIdx];
      if (userMessage.role !== 'user' || !hasApiMessageContent(userMessage)) {
        return;
      }

      const assistantMessage = session.messages[userIdx + 1];
      if (!assistantMessage || assistantMessage.role !== 'assistant' || !assistantMessage.isError) {
        return;
      }

      const snapshot = assistantMessage.requestSnapshot ?? userMessage.requestSnapshot;
      await sendMessage(
        userMessage.requestSnapshot?.apiContent ?? userMessage.content,
        userMessage.attachments,
        {
          displayContent: userMessage.content,
          sourceRefs: userMessage.requestSnapshot?.sourceRefs,
          retry: {
            userMessageId,
            assistantMessageId: assistantMessage.id,
          },
          invocation: userMessage.invocation,
          invocations:
            userMessage.invocations ??
            (userMessage.invocation ? [userMessage.invocation] : undefined),
          requestSnapshot: snapshot && modelId ? { ...snapshot, modelId } : snapshot,
        },
      );
    },
    [currentSessionId, isAILoading, sendMessage, sessions],
  );

  // 新建对话：仅进入草稿态，待用户首次发送后再落库
  const handleNewChat = useCallback(() => {
    setDraftPermission('danger-full-access');
    window.dispatchEvent(new CustomEvent('kb:close-manager'));
    setPendingProjectId(null);
    setCurrentSessionId(null);
    if (!isAuthenticated) {
      debouncedSave(sessions, null);
    }
  }, [sessions, debouncedSave, isAuthenticated]);

  /** 在指定项目下进入草稿对话（侧栏不展示，首次问答后落库） */
  const handleNewChatInProject = useCallback(
    (projectId: string) => {
      const trimmed = projectId.trim();
      if (!trimmed) {
        handleNewChat();
        return;
      }
      window.dispatchEvent(new CustomEvent('kb:close-manager'));
      setPendingProjectId(trimmed);
      setDraftPermission('danger-full-access');
      setCurrentSessionId(null);
      if (!isAuthenticated) {
        debouncedSave(sessions, null);
      }
    },
    [debouncedSave, handleNewChat, isAuthenticated, sessions],
  );

  // 处理用户登录后的数据同步
  useEffect(() => {
    const handleLoginSync = async () => {
      if (isAuthenticated && !hasSyncedAfterLogin && !chatSync.isSyncing) {
        console.log('用户登录成功，数据同步将自动进行');

        // 添加延迟确保cookie完全设置
        await new Promise((resolve) => setTimeout(resolve, 500));

        try {
          // 获取本地游客数据
          const guestSessions = chatStorage.getItem(storageKeys.CHAT_SESSIONS);
          const parsedGuestSessions: IChatSession[] = guestSessions
            ? JSON.parse(guestSessions)
            : [];

          // 加载云端数据（带重试机制）
          const cloudSessions = await loadCloudDataWithRetry();

          if (parsedGuestSessions.length > 0) {
            console.log(`发现 ${parsedGuestSessions.length} 个游客会话，开始同步到云端`);
            // 有游客数据，需要同步到云端
            const syncSuccess = await syncGuestDataWithRetry(parsedGuestSessions);

            if (syncSuccess) {
              console.log('游客数据同步成功，重新加载云端数据');
              // 同步成功后，重新加载云端数据（包含刚同步的数据）
              const updatedCloudSessions = await loadCloudDataWithRetry();
              setSessions(updatedCloudSessions);
              console.log(`同步后加载到 ${updatedCloudSessions.length} 个云端会话`);

              // 设置当前会话为最新的会话
              if (updatedCloudSessions.length > 0) {
                const latestSession = updatedCloudSessions.sort(
                  (a, b) => b.updatedAt - a.updatedAt,
                )[0];
                setCurrentSessionId(latestSession.id);
                console.log(`设置当前会话为: ${latestSession.title}`);
              }

              // 清空本地游客数据
              chatStorage.removeItem(storageKeys.CHAT_SESSIONS);
              chatStorage.removeItem(storageKeys.CURRENT_SESSION_ID);
              console.log('游客数据同步成功，本地数据已清空');
            } else {
              console.log('游客数据同步失败，使用现有云端数据');
              // 同步失败，但不清空游客数据，保留在本地
              // 合并游客数据和云端数据显示给用户
              const mergedSessions = [...parsedGuestSessions, ...cloudSessions];
              setSessions(mergedSessions);

              if (mergedSessions.length > 0) {
                const latestSession = mergedSessions.sort((a, b) => b.updatedAt - a.updatedAt)[0];
                setCurrentSessionId(latestSession.id);
              }
              console.log(`合并显示 ${mergedSessions.length} 个会话（游客+云端）`);
            }
          } else {
            console.log('没有游客数据，直接使用云端数据');
            // 没有游客数据，直接使用云端数据
            setSessions(cloudSessions);
            if (cloudSessions.length > 0) {
              const latestSession = cloudSessions.sort((a, b) => b.updatedAt - a.updatedAt)[0];
              setCurrentSessionId(latestSession.id);
            }
            console.log(`加载 ${cloudSessions.length} 个云端会话`);
          }

          setHasSyncedAfterLogin(true);
        } catch (error) {
          console.error('登录后数据同步失败:', error);
          // 同步失败时，标记为已同步，避免无限重试
          setHasSyncedAfterLogin(true);
        }
      }
    };

    // 带重试机制的云端数据加载 - 限制最大重试次数
    const loadCloudDataWithRetry = async (maxRetries = 2): Promise<IChatSession[]> => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          return await chatSync.loadCloudData();
        } catch (error: any) {
          console.warn(`加载云端数据失败 (尝试 ${i + 1}/${maxRetries}):`, error.message);
          if (i === maxRetries - 1) {
            // 最后一次失败，返回空数组而不是抛出错误
            console.error('加载云端数据最终失败，使用空数据');
            return [];
          }
          // 等待后重试，使用固定延迟避免指数增长
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      return [];
    };

    // 带重试机制的游客数据同步 - 限制最大重试次数
    const syncGuestDataWithRetry = async (
      guestSessions: IChatSession[],
      maxRetries = 2,
    ): Promise<boolean> => {
      for (let i = 0; i < maxRetries; i++) {
        try {
          return await chatSync.syncGuestData(guestSessions);
        } catch (error: any) {
          console.warn(`同步游客数据失败 (尝试 ${i + 1}/${maxRetries}):`, error.message);
          if (i === maxRetries - 1) {
            // 最后一次失败，返回false
            console.error('同步游客数据最终失败');
            return false;
          }
          // 等待后重试，使用固定延迟避免指数增长
          await new Promise((resolve) => setTimeout(resolve, 1000));
        }
      }
      return false;
    };

    // 只在认证状态变化且未同步时执行
    if (isAuthenticated && !hasSyncedAfterLogin) {
      handleLoginSync();
    }
  }, [isAuthenticated, hasSyncedAfterLogin]); // 移除chatSync依赖，避免循环

  // 处理用户登出后的状态重置
  useEffect(() => {
    if (!isAuthenticated && hasSyncedAfterLogin) {
      console.log('👋 用户登出，重置状态...');
      setHasSyncedAfterLogin(false);
      setSessions([]);
      setCurrentSessionId(null);
      console.log('🔄 情况3：登出后重新加载游客数据，将触发初始会话创建');
      // 重新加载游客数据
      loadFromStorage();
    }
  }, [isAuthenticated, hasSyncedAfterLogin, loadFromStorage]);

  // 组件挂载时加载游客数据（仅在游客模式下，仅执行一次）
  useEffect(() => {
    if (isAuthenticated || hasLoadedFromStorageRef.current) {
      return;
    }
    loadFromStorage();
    hasLoadedFromStorageRef.current = true;
  }, [isAuthenticated, loadFromStorage]);

  const recoveredRunIds = useRef(new Set<string>());
  const recoverTargets = useRef(new Map<string, { sessionId: string; messageId: string }>());
  useEffect(() => {
    if (!runtime) return;
    for (const session of sessions)
      for (const message of session.messages) {
        if (
          !message.runId ||
          recoveredRunIds.current.has(message.runId) ||
          abortControllersRef.current.has(session.id)
        )
          continue;
        recoverTargets.current.set(message.runId, { sessionId: session.id, messageId: message.id });
      }
  }, [runtime, sessions]);
  useEffect(() => {
    if (!runtime) return;
    let disposed = false,
      polling = false;
    const refresh = async () => {
      if (polling) return;
      polling = true;
      try {
        for (const [runId, target] of recoverTargets.current) {
          if (abortControllersRef.current.has(target.sessionId)) continue;
          try {
            const events = await runtime.port.events(runId, 0);
            if (
              disposed ||
              abortControllersRef.current.has(target.sessionId) ||
              !recoverTargets.current.has(runId)
            )
              continue;
            if (events === null) {
              // Renderer history can outlive the main database (e.g. imported/synced chats).
              // Missing durable runs cannot recover, so retain their saved output and stop polling.
              recoveredRunIds.current.add(runId);
              recoverTargets.current.delete(runId);
              const message = sessionsRef.current
                .find((session) => session.id === target.sessionId)
                ?.messages.find((message) => message.id === target.messageId);
              if (message && (message.runStatus === 'running' || message.isLoading)) {
                updateMessage(target.sessionId, target.messageId, {
                  runStatus: 'failed',
                  isLoading: false,
                  isError: true,
                });
                setSessionLoading(target.sessionId, false);
              }
              continue;
            }
            if (!events.length) continue;
            const projection = events.reduce(reduceRunEvent, emptyProjection());
            updateMessage(target.sessionId, target.messageId, {
              content: projection.content,
              thinkingContent: projection.thinking,
              runStatus: projection.status,
              runtimeEvents: projection.events,
              contextUsage: projection.contextUsage,
              goal: projection.goal,
              isLoading: projection.status === 'running',
              isError: projection.status === 'failed',
            });
            setSessionLoading(target.sessionId, projection.status === 'running');
            if (projection.status !== 'running') {
              recoveredRunIds.current.add(runId);
              recoverTargets.current.delete(runId);
            }
          } catch {
            /* Keep pending: the next poll recovers transient IPC failures. */
          }
        }
      } finally {
        polling = false;
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), 1500);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [runtime, updateMessage, setSessionLoading]);

  // 弹窗等外部写入持久化后刷新会话列表
  useEffect(() => {
    const handleExternalSessionsUpdate = () => {
      loadFromStorage();
    };
    window.addEventListener(AI_CHAT_SESSIONS_UPDATED_EVENT, handleExternalSessionsUpdate);
    return () => {
      window.removeEventListener(AI_CHAT_SESSIONS_UPDATED_EVENT, handleExternalSessionsUpdate);
    };
  }, [loadFromStorage]);

  // 清理定时器
  useEffect(() => {
    return () => {
      if (saveTimeoutRef.current) {
        clearTimeout(saveTimeoutRef.current);
      }
      if (autoCreateTimeoutRef.current) {
        clearTimeout(autoCreateTimeoutRef.current);
      }
    };
  }, []);

  return {
    sessions,
    currentSessionId,
    currentSession,
    currentProjectId,
    isAILoading,
    currentModel,
    isSessionGenerating,
    createNewSession,
    createSessionInProject,
    switchToSession,
    deleteSession,
    clearSession,
    deleteSessionsByProjectId,
    assignMissingProjectIds,
    updateSessionTitle,
    addMessage,
    updateMessage,
    deleteUserMessage,
    retryAssistantReply,
    sendMessage,
    stopGeneration,
    setCurrentModel: handleSetCurrentModel,
    handleNewChat,
    handleNewChatInProject,
    // 高级设置导出
    temperature,
    topP,
    systemPrompt,
    setTemperature,
    setTopP,
    setSystemPrompt,
    // RAG 设置导出
    kbEnabled,
    setKbEnabled,
    kbCollectionId,
    setKbCollectionId,
    agentMode,
    setAgentMode,
    permissionMode,
    setPermissionMode,
    refreshSessionsFromStorage: loadFromStorage,
  };
};
