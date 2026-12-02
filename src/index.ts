import { NodeRuntime } from "@effect/platform-node"
import { Effect, Layer, Logger } from "effect"
import { PairConfig } from "./config.ts"
import { serveNeovimRpc } from "./rpc/router.ts"
import { DurableService } from "./services/durable.ts"
import { NeovimService } from "./services/neovim.ts"
import { TryService } from "./services/try.ts"

// Neovim msgpack-rpc owns stdout; all logs must write strictly to stderr.
const StderrLogger = Logger.make((options) => {
  process.stderr.write(`${Logger.formatSimple.log(options)}\n`)
})

const DurableLayer = DurableService.layer.pipe(
  Layer.provide(TryService.layer),
  Layer.provide(PairConfig.layer)
)

const AppLayer = Layer.merge(DurableLayer, NeovimService.layer).pipe(
  Layer.provide(Logger.layer([StderrLogger]))
)

const program = Effect.scoped(serveNeovimRpc).pipe(
  Effect.provide(AppLayer)
)

NodeRuntime.runMain(program)
