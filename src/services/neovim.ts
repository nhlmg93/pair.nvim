import { Cause, Context, Effect, Layer, Queue } from "effect"
import { attach, type NeovimClient } from "neovim"
import { NeovimRpcError } from "../errors.ts"

export type LuaArg = NonNullable<Parameters<NeovimClient["executeLua"]>[1]>[number]

export interface RpcResponse {
  send(resp: unknown, isError?: boolean): void
}

export type RpcMessage =
  | {
      readonly kind: "request"
      readonly method: string
      readonly args: ReadonlyArray<unknown>
      readonly resp: RpcResponse
    }
  | {
      readonly kind: "notification"
      readonly method: string
      readonly args: ReadonlyArray<unknown>
    }

export interface BufferSnapshot {
  readonly name: string
  readonly filetype: string
  readonly lines: ReadonlyArray<string>
}

export interface NeovimServiceShape {
  readonly client: NeovimClient
  readonly incoming: Queue.Dequeue<RpcMessage, Cause.Done>
  readonly notify: (message: string, level?: number) => Effect.Effect<void, NeovimRpcError>
  readonly getCurrentBufferSnapshot: () => Effect.Effect<BufferSnapshot, NeovimRpcError>
  readonly emitEvent: (event: string, payload: LuaArg) => Effect.Effect<void, NeovimRpcError>
}

export class NeovimService extends Context.Service<NeovimService, NeovimServiceShape>()(
  "pair.nvim/services/NeovimService"
) {
  static readonly layer = Layer.effect(
    NeovimService,
    Effect.gen(function*() {
      const incoming = yield* Queue.unbounded<RpcMessage, Cause.Done>()

      const client = yield* Effect.acquireRelease(
        Effect.sync(() => {
          const nvim = attach({
            reader: process.stdin,
            writer: process.stdout,
          })

          // Register listeners synchronously right after attach so requests arriving
          // while downstream layers (e.g. SQLite / Pi Durable) initialize are buffered.
          nvim.on("request", (method: string, args: unknown, resp: RpcResponse) => {
            Queue.offerUnsafe(incoming, {
              kind: "request",
              method,
              args: Array.isArray(args) ? args : [],
              resp,
            })
          })

          nvim.on("notification", (method: string, args: unknown) => {
            Queue.offerUnsafe(incoming, {
              kind: "notification",
              method,
              args: Array.isArray(args) ? args : [],
            })
          })

          nvim.once("disconnect", () => {
            Queue.endUnsafe(incoming)
          })

          return nvim
        }),
        (nvim) =>
          Effect.gen(function*() {
            Queue.endUnsafe(incoming)
            yield* Effect.tryPromise(() => nvim.close()).pipe(Effect.ignore)
          })
      )

      const notify = Effect.fn("NeovimService.notify")(function*(message: string, level = 2) {
        yield* Effect.tryPromise({
          try: () => client.request("nvim_notify", [message, level, { title: "pair.nvim" }]),
          catch: (cause) => new NeovimRpcError({ method: "nvim_notify", cause }),
        })
      })

      const getCurrentBufferSnapshot = Effect.fn("NeovimService.getCurrentBufferSnapshot")(function*() {
        return yield* Effect.tryPromise({
          try: async () => {
            const buffer = await client.buffer
            const [name, filetype, lines] = await Promise.all([
              buffer.name,
              buffer.getOption("filetype"),
              buffer.lines,
            ])
            return {
              name,
              filetype: typeof filetype === "string" ? filetype : "",
              lines,
            }
          },
          catch: (cause) => new NeovimRpcError({ method: "getCurrentBufferSnapshot", cause }),
        })
      })

      const emitEvent = Effect.fn("NeovimService.emitEvent")(function*(event: string, payload: LuaArg) {
        yield* Effect.tryPromise({
          try: () => client.executeLua("require('pair.rpc')._on_event(...)", [event, payload]),
          catch: (cause) => new NeovimRpcError({ method: "nvim_exec_lua", cause }),
        })
      })

      return NeovimService.of({
        client,
        incoming,
        notify,
        getCurrentBufferSnapshot,
        emitEvent,
      })
    })
  )
}
