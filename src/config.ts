import * as os from "node:os"
import * as path from "node:path"
import { Config, Context, Effect, Layer } from "effect"

export interface PairConfigShape {
  readonly dbPath: string
  readonly provider: string
  readonly modelId: string
  readonly instructions: string
}

export class PairConfig extends Context.Service<PairConfig, PairConfigShape>()("pair.nvim/PairConfig") {
  static readonly layer = Layer.effect(
    PairConfig,
    Effect.gen(function*() {
      const defaultDbPath = path.join(os.homedir(), ".local", "share", "nvim", "pair", "durable.sqlite")
      const dbPath = yield* Config.String("PAIR_DB_PATH").pipe(Config.withDefault(defaultDbPath))
      const provider = yield* Config.String("PAIR_PROVIDER").pipe(Config.withDefault("anthropic"))
      const modelId = yield* Config.String("PAIR_MODEL_ID").pipe(Config.withDefault("claude-sonnet-4-6"))
      const instructions = yield* Config.String("PAIR_INSTRUCTIONS").pipe(
        Config.withDefault("You are Pair, a concise coding assistant embedded inside Neovim.")
      )

      return PairConfig.of({
        dbPath,
        provider,
        modelId,
        instructions,
      })
    })
  )
}
