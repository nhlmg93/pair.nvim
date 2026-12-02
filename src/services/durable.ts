import * as fs from "node:fs/promises"
import * as path from "node:path"
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context"
import {
  type AuthContext,
  createModels,
  InMemoryCredentialStore,
  InMemoryModelsStore,
} from "@earendil-works/pi-ai"
import { opencodeGoProvider } from "@earendil-works/pi-ai/providers/opencode-go"
import {
  AssistantEntry,
  type ConversationId,
  type Cursor,
  createRegistry,
  defineDoc,
  defineExtension,
  Harness,
  LiveDoc,
  type ToolRegistration,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import {
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools"
import { Cause, Context, Effect, Layer, Option, Queue, Redacted, Ref } from "effect"
import { PairConfig } from "../config.ts"
import { DurableHarnessError, type TryWorktreeError } from "../errors.ts"
import { createFindTool } from "../tools/find.ts"
import { createLsTool } from "../tools/ls.ts"
import { createPrototypeMutatingTools } from "../tools/prototype-tools.ts"
import { TryService } from "./try.ts"

type StoredSessionRecord = {
  conversationId: number
  name: string
  worktreePath: string
  repoRoot: string
  provider: string
  modelId: string
  createdAt: number
  lastActiveAt: number
  lastPrompt: string | null
  prototype?: boolean
}

type SessionsDocState = {
  lastActiveId: number | null
  sessions: Record<string, StoredSessionRecord>
}

const SessionsDoc = defineDoc<SessionsDocState>({
  kind: "pair.sessions",
  version: 1,
  scope: "session",
  initial: () => ({
    lastActiveId: null,
    sessions: {},
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
})

export type PrototypeStep = {
  stepId: number
  conversationId: number
  tool: "write" | "edit"
  path: string
  summary: string
  baseSha: string
  commitSha: string
  lnum: number
  worktreePath: string
  createdAt: number
}

type PrototypeStepsDocState = {
  nextStepId: number
  steps: PrototypeStep[]
}

const PrototypeStepsDoc = defineDoc<PrototypeStepsDocState>({
  kind: "pair.prototype.steps",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "current",
  initial: () => ({
    nextStepId: 1,
    steps: [],
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
})

export interface PiSession {
  readonly conversationId: ConversationId
  readonly name: string
  readonly worktreePath: string
  readonly repoRoot: string
  readonly provider: string
  readonly modelId: string
  readonly prototype: boolean
  readonly tools: ReadonlyArray<string>
}

export interface StartSessionOptions {
  readonly repoDir?: string | undefined
  readonly name?: string | undefined
  readonly forceNew?: boolean | undefined
  readonly prototype?: boolean | undefined
}

export interface StartSessionResult extends PiSession {
  readonly created: boolean
}

export interface SessionSummary {
  readonly conversationId: number
  readonly name: string
  readonly worktreePath: string
  readonly repoRoot: string
  readonly provider: string
  readonly modelId: string
  readonly createdAt: number
  readonly lastActiveAt: number
  readonly lastPrompt: string | null
  readonly active: boolean
}

export interface DurableStatus {
  readonly scheduling: string
  readonly liveTasks: number
  readonly pendingSubmissions: number
  readonly dataDir: string
  readonly dbPath: string
  readonly cwd: string
  readonly provider: string
  readonly modelId: string
  readonly authConfigured: boolean
  readonly authSource: string | null
  readonly tools: ReadonlyArray<string>
  readonly session: {
    readonly conversationId: number
    readonly name: string
    readonly worktreePath: string
    readonly repoRoot: string
  } | null
}

export interface AskResult {
  readonly conversationId: number
  readonly submissionId: number
  readonly status: string
  readonly reply: string
  readonly error: string | null
}

export interface ChatMessage {
  readonly id: number
  readonly role: "user" | "assistant" | "tool" | "error"
  readonly text: string
  readonly toolName?: string
  readonly isError?: boolean
  readonly durationMs?: number
}

export interface SessionTranscript {
  readonly conversationId: number
  readonly name: string | null
  readonly worktreePath: string | null
  readonly provider: string
  readonly modelId: string
  readonly running: boolean
  readonly partial: string | null
  readonly messages: ReadonlyArray<ChatMessage>
}

export interface DurableServiceShape {
  readonly harness: Harness
  readonly prototypeSteps: Queue.Dequeue<PrototypeStep, Cause.Done>
  readonly startSession: (
    options?: StartSessionOptions
  ) => Effect.Effect<StartSessionResult, DurableHarnessError | TryWorktreeError>
  readonly continueSession: () => Effect.Effect<PiSession | null, DurableHarnessError>
  readonly listSessions: () => Effect.Effect<ReadonlyArray<SessionSummary>, DurableHarnessError>
  readonly resumeSession: (conversationId: number) => Effect.Effect<PiSession | null, DurableHarnessError>
  readonly getPrototypeSteps: () => Effect.Effect<ReadonlyArray<PrototypeStep>, DurableHarnessError>
  readonly getTranscript: () => Effect.Effect<SessionTranscript, DurableHarnessError>
  readonly ask: (prompt: string) => Effect.Effect<AskResult, DurableHarnessError>
  readonly status: () => Effect.Effect<DurableStatus, DurableHarnessError>
  readonly abort: () => Effect.Effect<void, DurableHarnessError>
}

function createIsolatedAuthContext(): AuthContext {
  return {
    async env(name) {
      // Never inherit system Pi configuration variables.
      if (name.startsWith("PI_")) {
        return undefined
      }
      const value = process.env[name]
      return typeof value === "string" && value.trim().length > 0 ? value : undefined
    },
    // Self-contained: never probe ambient credential or config files on disk (e.g. ~/.pi, ~/.aws).
    async fileExists() {
      return false
    },
  }
}

function createSanitizedEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.startsWith("PI_") && value !== undefined) {
      env[key] = value
    }
  }
  return env
}

function summarizePrompt(prompt: string): string {
  const oneLine = prompt.replace(/\s+/g, " ").trim()
  return oneLine.length > 100 ? `${oneLine.slice(0, 97)}...` : oneLine
}

function formatToolCallSummary(name: string, args: unknown): string {
  if (!args || typeof args !== "object") {
    return `**${name}**`
  }
  const record = args as Record<string, unknown>
  if ((name === "read" || name === "write" || name === "edit" || name === "ls") && typeof record.path === "string") {
    return `**${name}** \`${record.path}\``
  }
  if (name === "ls") {
    return "**ls** `.`"
  }
  if (name === "find" && typeof record.pattern === "string") {
    const dir = typeof record.path === "string" && record.path.length > 0 ? ` in \`${record.path}\`` : ""
    return `**find** \`${record.pattern}\`${dir}`
  }
  const compact = JSON.stringify(args)
  const clipped = compact.length > 80 ? `${compact.slice(0, 77)}...` : compact
  return `**${name}** \`${clipped}\``
}

function extractToolCalls(content: unknown): Array<{ readonly id: string; readonly name: string; readonly arguments: unknown }> {
  if (!Array.isArray(content)) {
    return []
  }
  const calls: Array<{ readonly id: string; readonly name: string; readonly arguments: unknown }> = []
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      "type" in block &&
      block.type === "toolCall" &&
      "id" in block &&
      typeof block.id === "string" &&
      "name" in block &&
      typeof block.name === "string"
    ) {
      calls.push({
        id: block.id,
        name: block.name,
        arguments: "arguments" in block ? block.arguments : undefined,
      })
    }
  }
  return calls
}

function extractMessageText(content: unknown): string {
  if (typeof content === "string") {
    return content
  }
  if (!Array.isArray(content)) {
    return ""
  }
  const parts: string[] = []
  for (const block of content) {
    if (
      block &&
      typeof block === "object" &&
      "type" in block &&
      block.type === "text" &&
      "text" in block &&
      typeof block.text === "string"
    ) {
      parts.push(block.text)
    }
  }
  return parts.join("\n")
}

export class DurableService extends Context.Service<DurableService, DurableServiceShape>()(
  "pair.nvim/services/DurableService"
) {
  static readonly layer = Layer.effect(
    DurableService,
    Effect.gen(function*() {
      const config = yield* PairConfig
      const tryService = yield* TryService
      const activeSessionRef = yield* Ref.make<Option.Option<PiSession>>(Option.none())
      const prototypeStepsQueue = yield* Queue.unbounded<PrototypeStep, Cause.Done>()

      const readTool = createReadTool() as unknown as ToolRegistration
      const findTool = createFindTool() as unknown as ToolRegistration
      const lsTool = createLsTool() as unknown as ToolRegistration

      const tools: ReadonlyArray<ToolRegistration> = [
        readTool,
        createWriteTool() as unknown as ToolRegistration,
        createEditTool() as unknown as ToolRegistration,
        findTool,
        lsTool,
      ]
      const toolNames = tools.map((tool) => tool.name)

      const { writeTool: protoWriteTool, editTool: protoEditTool } = createPrototypeMutatingTools({
        async onCommit(commit, api, context) {
          const step = await api.commit(async (tx) => {
            const doc = await tx.doc(PrototypeStepsDoc, api.conversationId)
            const stepId = doc.nextStepId
            doc.nextStepId = stepId + 1
            const record: PrototypeStep = {
              stepId,
              conversationId: commit.conversationId,
              tool: commit.tool,
              path: commit.path,
              summary: commit.summary,
              baseSha: commit.baseSha,
              commitSha: commit.commitSha,
              lnum: commit.lnum,
              worktreePath: commit.worktreePath,
              createdAt: commit.createdAt,
            }
            doc.steps.push(record)
            return record
          }, context)
          Queue.offerUnsafe(prototypeStepsQueue, step)
        },
      })

      const prototypeTools: ReadonlyArray<ToolRegistration> = [
        readTool,
        protoWriteTool,
        protoEditTool,
        findTool,
        lsTool,
      ]

      const pairExtension = defineExtension({
        name: "pair.nvim",
        tools,
      })

      const prototypeExtension = defineExtension({
        name: "pair.prototype",
        tools: prototypeTools,
      })

      const registry = createRegistry()
      registry.install(pairExtension)
      registry.install(prototypeExtension)

      const credentials = new InMemoryCredentialStore()
      const isolatedModels = createModels({
        credentials,
        modelsStore: new InMemoryModelsStore(),
        authContext: createIsolatedAuthContext(),
        identity: { attribution: null },
      })
      isolatedModels.setProvider(opencodeGoProvider())

      const harness = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            await fs.mkdir(config.dataDir, { recursive: true })
            await fs.mkdir(path.dirname(config.dbPath), { recursive: true })

            const storage = await openNodeSqliteStorage(config.dbPath, { prefix: "pair_" })

            if (Option.isSome(config.apiKey)) {
              const key = Redacted.value(config.apiKey.value)
              await credentials.modify(config.provider, async () => ({
                type: "api_key",
                key,
              }))
            }

            const sanitizedShellEnv = createSanitizedEnv()
            const instance = await Harness.open(
              storage,
              {
                models: isolatedModels,
                registry,
                identity: { attribution: null },
                settings: {
                  extensions: [pairExtension],
                },
                env: (target) =>
                  new NodeExecutionEnv({
                    cwd: target.cwd ?? config.cwd,
                    shellEnv: sanitizedShellEnv,
                  }),
                onReport: (report) => {
                  process.stderr.write(`[pair.nvim] pi-durable report (${report.kind}): ${String(report.error)}\n`)
                },
              },
              ctx
            )

            instance.resume()
            return instance
          },
          catch: (cause) => new DurableHarnessError({ operation: "open", cause }),
        }),
        (instance) =>
          Effect.gen(function*() {
            Queue.endUnsafe(prototypeStepsQueue)
            yield* Effect.tryPromise(() => instance.close(BACKGROUND_CONTEXT)).pipe(Effect.ignore)
          })
      )

      const makeAgentChange = (cwd: string, prototype = false) => ({
        model: {
          provider: config.provider,
          modelId: config.modelId,
        },
        extensions: [prototype ? prototypeExtension : pairExtension],
        tools: prototype ? prototypeTools : tools,
        modelTools: prototype ? prototypeTools : tools,
        cwd,
        instructions: prototype
          ? `${config.instructions}\n\nYou are working in Pair Prototype mode. Break changes into small, logical write/edit steps and provide a clear, concise 'summary' commit message on every write and edit call so the user can step through each commit in their quickfix list.`
          : config.instructions,
      })

      const recordSession = Effect.fn("DurableService.recordSession")(function*(
        record: StoredSessionRecord
      ) {
        yield* Effect.tryPromise({
          try: (signal) =>
            harness.commit(
              async (tx) => {
                const doc = await tx.doc(SessionsDoc)
                doc.sessions[String(record.conversationId)] = record
                doc.lastActiveId = record.conversationId
              },
              withAbortSignal(signal, BACKGROUND_CONTEXT)
            ),
          catch: (cause) => new DurableHarnessError({ operation: "recordSession", cause }),
        })
      })

      const touchSession = Effect.fn("DurableService.touchSession")(function*(
        conversationId: number,
        lastPrompt?: string
      ) {
        yield* Effect.tryPromise({
          try: (signal) =>
            harness.commit(
              async (tx) => {
                const doc = await tx.doc(SessionsDoc)
                const existing = doc.sessions[String(conversationId)]
                if (existing) {
                  existing.lastActiveAt = Date.now()
                  if (lastPrompt !== undefined) {
                    existing.lastPrompt = summarizePrompt(lastPrompt)
                  }
                  doc.lastActiveId = conversationId
                }
              },
              withAbortSignal(signal, BACKGROUND_CONTEXT)
            ),
          catch: (cause) => new DurableHarnessError({ operation: "touchSession", cause }),
        })
      })

      const ensureRoot = Effect.fn("DurableService.ensureRoot")(function*() {
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const root = await harness.root(ctx, {
              agent: makeAgentChange(config.cwd),
            })

            const currentAgent = await root.agent(ctx)
            if (
              currentAgent.model?.provider !== config.provider ||
              currentAgent.model?.modelId !== config.modelId ||
              currentAgent.cwd !== config.cwd
            ) {
              await root.configure(makeAgentChange(config.cwd), ctx)
            }

            return root
          },
          catch: (cause) => new DurableHarnessError({ operation: "root", cause }),
        })
      })

      const resolveActiveConversation = Effect.fn("DurableService.resolveActiveConversation")(function*() {
        const current = yield* Ref.get(activeSessionRef)
        if (Option.isSome(current)) {
          const existing = yield* Effect.tryPromise({
            try: (signal) => harness.conversation(current.value.conversationId, withAbortSignal(signal, BACKGROUND_CONTEXT)),
            catch: (cause) => new DurableHarnessError({ operation: "conversation", cause }),
          })
          if (existing) {
            return existing
          }
        }
        return yield* ensureRoot()
      })

      const attachStoredSession = Effect.fn("DurableService.attachStoredSession")(function*(
        stored: StoredSessionRecord
      ) {
        const conversation = yield* Effect.tryPromise({
          try: (signal) =>
            harness.conversation(
              stored.conversationId as ConversationId,
              withAbortSignal(signal, BACKGROUND_CONTEXT)
            ),
          catch: (cause) => new DurableHarnessError({ operation: "conversation", cause }),
        })

        if (!conversation) {
          return null
        }

        const session: PiSession = {
          conversationId: conversation.id,
          name: stored.name,
          worktreePath: stored.worktreePath,
          repoRoot: stored.repoRoot,
          provider: stored.provider,
          modelId: stored.modelId,
          prototype: stored.prototype === true,
          tools: toolNames,
        }

        yield* Ref.set(activeSessionRef, Option.some(session))
        yield* touchSession(conversation.id)
        return session
      })

      const startSession = Effect.fn("DurableService.startSession")(function*(options?: StartSessionOptions) {
        const existing = yield* Ref.get(activeSessionRef)
        const requestedName = options?.name?.trim()
        const isPrototype = options?.prototype === true
        const shouldReuse =
          Option.isSome(existing) &&
          !options?.forceNew &&
          (!requestedName || requestedName.length === 0) &&
          existing.value.prototype === isPrototype

        if (shouldReuse) {
          yield* touchSession(existing.value.conversationId)
          return {
            ...existing.value,
            created: false,
          }
        }

        const worktree = yield* tryService.createWorktree({
          repoDir: options?.repoDir ?? config.cwd,
          name: requestedName || (isPrototype ? "prototype" : undefined),
        })

        const conversation = yield* Effect.tryPromise({
          try: (signal) =>
            harness.createConversation(
              {
                ownership: { kind: "ownerless" },
                agent: makeAgentChange(worktree.path, isPrototype),
              },
              withAbortSignal(signal, BACKGROUND_CONTEXT)
            ),
          catch: (cause) => new DurableHarnessError({ operation: "createConversation", cause }),
        })

        const now = Date.now()
        const session: PiSession = {
          conversationId: conversation.id,
          name: worktree.name,
          worktreePath: worktree.path,
          repoRoot: worktree.repoRoot,
          provider: config.provider,
          modelId: config.modelId,
          prototype: isPrototype,
          tools: toolNames,
        }

        yield* recordSession({
          conversationId: conversation.id,
          name: worktree.name,
          worktreePath: worktree.path,
          repoRoot: worktree.repoRoot,
          provider: config.provider,
          modelId: config.modelId,
          createdAt: now,
          lastActiveAt: now,
          lastPrompt: null,
          prototype: isPrototype,
        })
        yield* Ref.set(activeSessionRef, Option.some(session))

        return {
          ...session,
          created: true,
        }
      })

      const getPrototypeSteps = Effect.fn("DurableService.getPrototypeSteps")(function*() {
        const conversation = yield* resolveActiveConversation()
        const snapshot = yield* Effect.tryPromise({
          try: (signal) => harness.snapshot(PrototypeStepsDoc, conversation.id, withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "getPrototypeSteps", cause }),
        })
        return snapshot ? [...snapshot.steps] : []
      })

      const listSessions = Effect.fn("DurableService.listSessions")(function*() {
        const activeSession = yield* Ref.get(activeSessionRef)
        const activeId = Option.isSome(activeSession) ? activeSession.value.conversationId : null

        const snapshot = yield* Effect.tryPromise({
          try: (signal) => harness.snapshot(SessionsDoc, withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "listSessions", cause }),
        })

        if (!snapshot) {
          return []
        }

        return Object.values(snapshot.sessions)
          .map((item): SessionSummary => ({
            conversationId: item.conversationId,
            name: item.name,
            worktreePath: item.worktreePath,
            repoRoot: item.repoRoot,
            provider: item.provider,
            modelId: item.modelId,
            createdAt: item.createdAt,
            lastActiveAt: item.lastActiveAt,
            lastPrompt: item.lastPrompt,
            active: activeId === item.conversationId,
          }))
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.conversationId - a.conversationId)
      })

      const continueSession = Effect.fn("DurableService.continueSession")(function*() {
        const snapshot = yield* Effect.tryPromise({
          try: (signal) => harness.snapshot(SessionsDoc, withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "continueSession", cause }),
        })

        if (!snapshot) {
          return null
        }

        const candidates: StoredSessionRecord[] = []
        if (snapshot.lastActiveId !== null) {
          const last = snapshot.sessions[String(snapshot.lastActiveId)]
          if (last) {
            candidates.push(last)
          }
        }

        const remaining = Object.values(snapshot.sessions)
          .filter((item) => item.conversationId !== snapshot.lastActiveId)
          .sort((a, b) => b.lastActiveAt - a.lastActiveAt || b.conversationId - a.conversationId)
        candidates.push(...remaining)

        for (const candidate of candidates) {
          const attached = yield* attachStoredSession(candidate)
          if (attached) {
            return attached
          }
        }

        return null
      })

      const resumeSession = Effect.fn("DurableService.resumeSession")(function*(conversationId: number) {
        const snapshot = yield* Effect.tryPromise({
          try: (signal) => harness.snapshot(SessionsDoc, withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "resumeSession", cause }),
        })

        const stored = snapshot?.sessions[String(conversationId)]
        if (!stored) {
          return null
        }

        return yield* attachStoredSession(stored)
      })

      const getTranscript = Effect.fn("DurableService.getTranscript")(function*() {
        const conversation = yield* resolveActiveConversation()
        const activeSession = yield* Ref.get(activeSessionRef)

        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const [agent, live] = await Promise.all([
              conversation.agent(ctx),
              harness.snapshot(LiveDoc, conversation.id, ctx),
            ])

            const allEntries: Array<Awaited<ReturnType<typeof conversation.entries>>["items"][number]> = []
            let cursor: Cursor | undefined = undefined
            while (true) {
              const page = await conversation.entries({ order: "ascending" }, 200, cursor, ctx)
              allEntries.push(...page.items)
              if (!page.next) {
                break
              }
              cursor = page.next
            }

            const toolResults = new Map<
              string,
              { readonly isError: boolean; readonly durationMs?: number; readonly text: string }
            >()
            for (const entry of allEntries) {
              if (ToolResultEntry.is(entry) && entry.model && entry.model.length > 0) {
                const msg = entry.model[0]
                if (msg && msg.role === "toolResult" && typeof msg.toolCallId === "string") {
                  const durationMs =
                    "durationMs" in msg && typeof msg.durationMs === "number" ? msg.durationMs : undefined
                  toolResults.set(msg.toolCallId, {
                    isError: Boolean(msg.isError),
                    ...(durationMs !== undefined ? { durationMs } : {}),
                    text: extractMessageText(msg.content).trim(),
                  })
                }
              }
            }

            const messages: ChatMessage[] = []
            for (const entry of allEntries) {
              if (UserEntry.is(entry) && entry.model && entry.model.length > 0) {
                const message = entry.model[0]
                if (message && message.role === "user") {
                  const text = extractMessageText(message.content).trim()
                  if (text.length > 0) {
                    messages.push({ id: entry.id, role: "user", text })
                  }
                }
              } else if (AssistantEntry.is(entry) && entry.model && entry.model.length > 0) {
                const message = entry.model[0]
                if (message && message.role === "assistant") {
                  const text = extractMessageText(message.content).trim()
                  if (text.length > 0) {
                    messages.push({ id: entry.id, role: "assistant", text })
                  }
                  const toolCalls = extractToolCalls(message.content)
                  for (const call of toolCalls) {
                    const result = toolResults.get(call.id)
                    const summary = formatToolCallSummary(call.name, call.arguments)
                    const durationSuffix =
                      result?.durationMs !== undefined ? ` (${result.durationMs}ms)` : ""
                    const errorSuffix =
                      result?.isError
                        ? ` — error: ${result.text.split("\n")[0] ?? "failed"}`
                        : ""
                    messages.push({
                      id: entry.id,
                      role: "tool",
                      toolName: call.name,
                      ...(result?.isError !== undefined ? { isError: result.isError } : {}),
                      ...(result?.durationMs !== undefined ? { durationMs: result.durationMs } : {}),
                      text: `${summary}${durationSuffix}${errorSuffix}`,
                    })
                  }
                  if (text.length === 0 && toolCalls.length === 0 && message.stopReason === "error" && message.errorMessage) {
                    messages.push({ id: entry.id, role: "error", text: message.errorMessage })
                  }
                }
              }
            }

            const partialText = live?.generation?.message
              ? extractMessageText(live.generation.message.content).trim()
              : ""

            return {
              conversationId: conversation.id,
              name: Option.isSome(activeSession) ? activeSession.value.name : null,
              worktreePath: Option.isSome(activeSession) ? activeSession.value.worktreePath : null,
              provider: agent.model?.provider ?? config.provider,
              modelId: agent.model?.modelId ?? config.modelId,
              running: live?.run !== undefined,
              partial: partialText.length > 0 ? partialText : null,
              messages,
            }
          },
          catch: (cause) => new DurableHarnessError({ operation: "getTranscript", cause }),
        })
      })

      const ask = Effect.fn("DurableService.ask")(function*(prompt: string) {
        const conversation = yield* resolveActiveConversation()
        yield* touchSession(conversation.id, prompt)
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const submission = await conversation.submit(
              {
                type: "input",
                content: prompt,
              },
              ctx
            )
            const settled = await submission.wait(ctx)

            let reply = ""
            let error: string | null = null
            const page = await conversation.entries({}, 20, undefined, ctx)
            for (const entry of page.items) {
              if (AssistantEntry.is(entry) && entry.model && entry.model.length > 0) {
                const message = entry.model[0]
                if (message && message.role === "assistant") {
                  reply = extractMessageText(message.content)
                  if (message.stopReason === "error" && message.errorMessage) {
                    error = message.errorMessage
                  }
                  break
                }
              }
            }

            if (!error && settled.status === "unanswered") {
              error =
                typeof settled.detail === "string"
                  ? settled.detail
                  : settled.detail !== undefined
                    ? JSON.stringify(settled.detail)
                    : (settled.reason ?? "Request went unanswered")
            }

            return {
              conversationId: conversation.id,
              submissionId: submission.id,
              status: settled.status,
              reply,
              error,
            }
          },
          catch: (cause) => new DurableHarnessError({ operation: "ask", cause }),
        })
      })

      const status = Effect.fn("DurableService.status")(function*() {
        const conversation = yield* resolveActiveConversation()
        const activeSession = yield* Ref.get(activeSessionRef)
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const [inspection, agent, authCheck] = await Promise.all([
              harness.inspect(ctx),
              conversation.agent(ctx),
              isolatedModels.checkAuth(config.provider, { signal }),
            ])
            return {
              scheduling: inspection.scheduling,
              liveTasks: inspection.tasks.length,
              pendingSubmissions: inspection.submissions.length,
              dataDir: config.dataDir,
              dbPath: config.dbPath,
              cwd: agent.cwd ?? config.cwd,
              provider: agent.model?.provider ?? config.provider,
              modelId: agent.model?.modelId ?? config.modelId,
              authConfigured: authCheck !== undefined,
              authSource: authCheck?.source ?? null,
              tools: agent.tools.map((tool) => tool.name),
              session: Option.isSome(activeSession)
                ? {
                    conversationId: activeSession.value.conversationId,
                    name: activeSession.value.name,
                    worktreePath: activeSession.value.worktreePath,
                    repoRoot: activeSession.value.repoRoot,
                  }
                : null,
            }
          },
          catch: (cause) => new DurableHarnessError({ operation: "status", cause }),
        })
      })

      const abort = Effect.fn("DurableService.abort")(function*() {
        const conversation = yield* resolveActiveConversation()
        yield* Effect.tryPromise({
          try: (signal) => conversation.abort(withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "abort", cause }),
        })
      })

      return DurableService.of({
        harness,
        prototypeSteps: prototypeStepsQueue,
        startSession,
        continueSession,
        listSessions,
        resumeSession,
        getPrototypeSteps,
        getTranscript,
        ask,
        status,
        abort,
      })
    })
  )
}
