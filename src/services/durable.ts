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
import { Context, Effect, Layer, Option, Redacted } from "effect"
import { PairConfig } from "../config.ts"
import { DurableHarnessError } from "../errors.ts"
import { createFindTool } from "../tools/find.ts"
import { createLsTool } from "../tools/ls.ts"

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
}

export interface AskResult {
  readonly submissionId: number
  readonly status: string
  readonly reply: string
}

export interface DurableServiceShape {
  readonly harness: Harness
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

      const tools: ReadonlyArray<ToolRegistration> = [
        createReadTool() as unknown as ToolRegistration,
        createWriteTool() as unknown as ToolRegistration,
        createEditTool() as unknown as ToolRegistration,
        createFindTool() as unknown as ToolRegistration,
        createLsTool() as unknown as ToolRegistration,
      ]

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

      const ensureRoot = Effect.fn("DurableService.ensureRoot")(function*() {
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const root = await harness.root(ctx, {
              agent: {
                model: {
                  provider: config.provider,
                  modelId: config.modelId,
                },
                extensions: [pairExtension],
                tools,
                modelTools: tools,
                cwd: config.cwd,
                instructions: config.instructions,
              },
            })

            const currentAgent = await root.agent(ctx)
            if (
              currentAgent.model?.provider !== config.provider ||
              currentAgent.model?.modelId !== config.modelId ||
              currentAgent.cwd !== config.cwd
            ) {
              await root.configure(
                {
                  model: {
                    provider: config.provider,
                    modelId: config.modelId,
                  },
                  extensions: [pairExtension],
                  tools,
                  modelTools: tools,
                  cwd: config.cwd,
                  instructions: config.instructions,
                },
                ctx
              )
            }

            return root
          },
          catch: (cause) => new DurableHarnessError({ operation: "root", cause }),
        })
      })

      const ask = Effect.fn("DurableService.ask")(function*(prompt: string) {
        const root = yield* ensureRoot()
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const submission = await root.submit(
              {
                type: "input",
                content: prompt,
              },
              ctx
            )
            const settled = await submission.wait(ctx)

            let reply = ""
            const page = await root.entries({}, 20, undefined, ctx)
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
              submissionId: submission.id,
              status: settled.status,
              reply,
            }
          },
          catch: (cause) => new DurableHarnessError({ operation: "ask", cause }),
        })
      })

      const status = Effect.fn("DurableService.status")(function*() {
        const root = yield* ensureRoot()
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            const [inspection, agent, authCheck] = await Promise.all([
              harness.inspect(ctx),
              root.agent(ctx),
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
            }
          },
          catch: (cause) => new DurableHarnessError({ operation: "status", cause }),
        })
      })

      const abort = Effect.fn("DurableService.abort")(function*() {
        const root = yield* ensureRoot()
        yield* Effect.tryPromise({
          try: (signal) => root.abort(withAbortSignal(signal, BACKGROUND_CONTEXT)),
          catch: (cause) => new DurableHarnessError({ operation: "abort", cause }),
        })
      })

      return DurableService.of({
        harness,
        ask,
        status,
        abort,
      })
    })
  )
}
