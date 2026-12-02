import { NodeRuntime } from "@effect/platform-node"
import { Effect, Layer, Logger } from "effect"
import { PairConfig } from "./config.ts"
import { serveNeovimRpc } from "./rpc/router.ts"
import { DurableService } from "./services/durable.ts"
import { NeovimService } from "./services/neovim.ts"

// Neovim msgpack-rpc owns stdout; all logs must write strictly to stderr.
const StderrLogger = Logger.make((options) => {
  process.stderr.write(`${Logger.formatSimple.log(options)}\n`)
})

const AppLayer = Layer.merge(
  DurableService.layer.pipe(Layer.provide(PairConfig.layer)),
  NeovimService.layer
).pipe(
  Layer.provide(Logger.layer([StderrLogger]))
)

const program = Effect.scoped(serveNeovimRpc).pipe(
  Effect.provide(AppLayer)
)

NodeRuntime.runMain(program)
