import * as fs from "node:fs/promises"
import * as path from "node:path"
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context"
import { builtinModels } from "@earendil-works/pi-ai/providers/all"
import {
  AssistantEntry,
  createRegistry,
  defineExtension,
  defineTool,
  Harness,
} from "@earendil-works/pi-durable"
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node"
import { Context, Effect, Layer } from "effect"
import { PairConfig } from "../config.ts"
import { DurableHarnessError } from "../errors.ts"
import { NeovimService } from "./neovim.ts"

export interface DurableStatus {
  readonly scheduling: string
  readonly liveTasks: number
  readonly pendingSubmissions: number
  readonly dbPath: string
  readonly provider: string
  readonly modelId: string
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

export class DurableService extends Context.Service<DurableService, DurableServiceShape>()(
  "pair.nvim/services/DurableService"
) {
  static readonly layer = Layer.effect(
    DurableService,
    Effect.gen(function*() {
      const config = yield* PairConfig
      const nvim = yield* NeovimService

      const registry = createRegistry()

      const getCurrentBufferTool = defineTool({
        name: "nvim_get_current_buffer",
        description: "Read the filename, filetype, and contents of the current Neovim buffer.",
        replay: "safe",
        parameters: {
          type: "object",
          properties: {},
          additionalProperties: false,
        } as const,
        async execute() {
          const snapshot = await Effect.runPromise(nvim.getCurrentBufferSnapshot())
          const header = `Buffer: ${snapshot.name || "[No Name]"} (filetype: ${snapshot.filetype || "none"})`
          return {
            output: [
              {
                type: "text",
                text: `${header}\n\n${snapshot.lines.join("\n")}`,
              },
            ],
          }
        },
      })

      registry.install(
        defineExtension({
          name: "pair.nvim",
          tools: [getCurrentBufferTool],
        })
      )

      const harness = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: async (signal) => {
            const ctx = withAbortSignal(signal, BACKGROUND_CONTEXT)
            await fs.mkdir(path.dirname(config.dbPath), { recursive: true })
            const storage = await openNodeSqliteStorage(config.dbPath, { prefix: "pair_" })
            const models = builtinModels()
            const instance = await Harness.open(
              storage,
              {
                models,
                registry,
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
          try: (signal) =>
            harness.root(withAbortSignal(signal, BACKGROUND_CONTEXT), {
              agent: {
                model: {
                  provider: config.provider,
                  modelId: config.modelId,
                },
                instructions: config.instructions,
              },
            }),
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
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const inspection = await harness.inspect(withAbortSignal(signal, BACKGROUND_CONTEXT))
            return {
              scheduling: inspection.scheduling,
              liveTasks: inspection.tasks.length,
              pendingSubmissions: inspection.submissions.length,
              dbPath: config.dbPath,
              provider: config.provider,
              modelId: config.modelId,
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
