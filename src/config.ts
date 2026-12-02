import * as os from "node:os"
import * as path from "node:path"
import { Config, Context, Effect, Layer, Option, type Redacted } from "effect"

export interface PairConfigShape {
  readonly dataDir: string
  readonly dbPath: string
  readonly cwd: string
  readonly provider: string
  readonly modelId: string
  readonly apiKey: Option.Option<Redacted.Redacted<string>>
  readonly instructions: string
}

export class PairConfig extends Context.Service<PairConfig, PairConfigShape>()("pair.nvim/PairConfig") {
  static readonly layer = Layer.effect(
    PairConfig,
    Effect.gen(function*() {
      const defaultDataDir = path.join(os.homedir(), ".local", "share", "nvim", "pair")
      const dataDir = yield* Config.String("PAIR_DATA_DIR").pipe(Config.withDefault(defaultDataDir))
      const dbPath = yield* Config.String("PAIR_DB_PATH").pipe(
        Config.withDefault(path.join(dataDir, "durable.sqlite"))
      )
      const cwd = yield* Config.String("PAIR_CWD").pipe(Config.withDefault(process.cwd()))
      const provider = yield* Config.String("PAIR_PROVIDER").pipe(Config.withDefault("opencode-go"))
      const modelId = yield* Config.String("PAIR_MODEL_ID").pipe(Config.withDefault("deepseek-v4.1-flash"))
      const apiKey = yield* Config.option(Config.Redacted("PAIR_API_KEY"))
      const instructions = yield* Config.String("PAIR_INSTRUCTIONS").pipe(
        Config.withDefault("You are Pair, a concise coding assistant embedded inside Neovim.")
      )

      return PairConfig.of({
        dataDir,
        dbPath,
        cwd,
        provider,
        modelId,
        apiKey,
        instructions,
      })
    })
  )
}
