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
  createRegistry,
  defineExtension,
  Harness,
  type ToolRegistration,
} from "@earendil-works/pi-durable"
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import {
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools"
import { Context, Effect, Layer, Option, Redacted, Ref } from "effect"
import { PairConfig } from "../config.ts"
import { DurableHarnessError, type TryWorktreeError } from "../errors.ts"
import { createFindTool } from "../tools/find.ts"
import { createLsTool } from "../tools/ls.ts"
import { TryService } from "./try.ts"

export interface PiSession {
  readonly conversationId: ConversationId
  readonly name: string
  readonly worktreePath: string
  readonly repoRoot: string
  readonly provider: string
  readonly modelId: string
  readonly tools: ReadonlyArray<string>
}

export interface StartSessionOptions {
  readonly repoDir?: string | undefined
  readonly name?: string | undefined
  readonly forceNew?: boolean | undefined
}

export interface StartSessionResult extends PiSession {
  readonly created: boolean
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
}

export interface DurableServiceShape {
  readonly harness: Harness
  readonly startSession: (
    options?: StartSessionOptions
  ) => Effect.Effect<StartSessionResult, DurableHarnessError | TryWorktreeError>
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

export class DurableService extends Context.Service<DurableService, DurableServiceShape>()(
  "pair.nvim/services/DurableService"
) {
  static readonly layer = Layer.effect(
    DurableService,
    Effect.gen(function*() {
      const config = yield* PairConfig
      const tryService = yield* TryService
      const activeSessionRef = yield* Ref.make<Option.Option<PiSession>>(Option.none())

      const tools: ReadonlyArray<ToolRegistration> = [
        createReadTool() as unknown as ToolRegistration,
        createWriteTool() as unknown as ToolRegistration,
        createEditTool() as unknown as ToolRegistration,
        createFindTool() as unknown as ToolRegistration,
        createLsTool() as unknown as ToolRegistration,
      ]
      const toolNames = tools.map((tool) => tool.name)

      const pairExtension = defineExtension({
        name: "pair.nvim",
        tools,
      })

      const registry = createRegistry()
      registry.install(pairExtension)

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
          Effect.tryPromise(() => instance.close(BACKGROUND_CONTEXT)).pipe(
            Effect.ignore
          )
      )

      const makeAgentChange = (cwd: string) => ({
        model: {
          provider: config.provider,
          modelId: config.modelId,
        },
        extensions: [pairExtension],
        tools,
        modelTools: tools,
        cwd,
        instructions: config.instructions,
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

      const startSession = Effect.fn("DurableService.startSession")(function*(options?: StartSessionOptions) {
        const existing = yield* Ref.get(activeSessionRef)
        const requestedName = options?.name?.trim()
        const shouldReuse = Option.isSome(existing) && !options?.forceNew && (!requestedName || requestedName.length === 0)

        if (shouldReuse) {
          return {
            ...existing.value,
            created: false,
          }
        }

        const worktree = yield* tryService.createWorktree({
          repoDir: options?.repoDir ?? config.cwd,
          name: requestedName,
        })

        const conversation = yield* Effect.tryPromise({
          try: (signal) =>
            harness.createConversation(
              {
                ownership: { kind: "ownerless" },
                agent: makeAgentChange(worktree.path),
              },
              withAbortSignal(signal, BACKGROUND_CONTEXT)
            ),
          catch: (cause) => new DurableHarnessError({ operation: "createConversation", cause }),
        })

        const session: PiSession = {
          conversationId: conversation.id,
          name: worktree.name,
          worktreePath: worktree.path,
          repoRoot: worktree.repoRoot,
          provider: config.provider,
          modelId: config.modelId,
          tools: toolNames,
        }

        yield* Ref.set(activeSessionRef, Option.some(session))

        return {
          ...session,
          created: true,
        }
      })

      const ask = Effect.fn("DurableService.ask")(function*(prompt: string) {
        const conversation = yield* resolveActiveConversation()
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
            const page = await conversation.entries({}, 20, undefined, ctx)
            for (const entry of page.items) {
              if (AssistantEntry.is(entry) && entry.model && entry.model.length > 0) {
                const message = entry.model[0]
                if (message && message.role === "assistant") {
                  reply = message.content
                    .filter((part): part is { type: "text"; text: string } => part.type === "text")
                    .map((part) => part.text)
                    .join("\n")
                  break
                }
              }
            }

            return {
              conversationId: conversation.id,
              submissionId: submission.id,
              status: settled.status,
              reply,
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
        startSession,
        ask,
        status,
        abort,
      })
    })
  )
}
