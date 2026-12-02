import { Cause, Effect, Exit, Schema, Stream } from "effect"
import { RpcDecodeError, UnknownRpcMethodError } from "../errors.ts"
import { DurableService } from "../services/durable.ts"
import { NeovimService, type RpcMessage } from "../services/neovim.ts"

const AskArgsSchema = Schema.Tuple([Schema.NonEmptyString])
const decodeAskArgs = Schema.decodeUnknownEffect(AskArgsSchema)

const StartSessionOptionsSchema = Schema.Struct({
  repoDir: Schema.optional(Schema.NonEmptyString),
  name: Schema.optional(Schema.String),
  forceNew: Schema.optional(Schema.Boolean),
  prototype: Schema.optional(Schema.Boolean),
})
const StartSessionArgsSchema = Schema.Tuple([Schema.optional(StartSessionOptionsSchema)])
const decodeStartSessionArgs = Schema.decodeUnknownEffect(StartSessionArgsSchema)

const SessionPromptOptionsSchema = Schema.Struct({
  prompt: Schema.NonEmptyString,
  repoDir: Schema.optional(Schema.NonEmptyString),
  name: Schema.optional(Schema.String),
  forceNew: Schema.optional(Schema.Boolean),
  prototype: Schema.optional(Schema.Boolean),
})
const SessionPromptArgsSchema = Schema.Tuple([SessionPromptOptionsSchema])
const decodeSessionPromptArgs = Schema.decodeUnknownEffect(SessionPromptArgsSchema)

const ResumeSessionOptionsSchema = Schema.Struct({
  conversationId: Schema.Int,
})
const ResumeSessionArgsSchema = Schema.Tuple([ResumeSessionOptionsSchema])
const decodeResumeSessionArgs = Schema.decodeUnknownEffect(ResumeSessionArgsSchema)

const dispatchRequest = Effect.fn("RpcRouter.dispatchRequest")(function*(method: string, args: ReadonlyArray<unknown>) {
  const durable = yield* DurableService

  switch (method) {
    case "pair/ping": {
      return {
        ok: true,
        runtime: "effect+pi-durable",
        pid: process.pid,
      }
    }

    case "pair/status": {
      return yield* durable.status()
    }

    case "pair/session/start": {
      const normalizedArgs = args.length === 0 ? [undefined] : args
      const [options] = yield* decodeStartSessionArgs(normalizedArgs).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      return yield* durable.startSession(options)
    }

    case "pair/session/prompt": {
      const [options] = yield* decodeSessionPromptArgs(args).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      const session = yield* durable.startSession({
        repoDir: options.repoDir,
        name: options.name,
        forceNew: options.forceNew,
        prototype: options.prototype,
      })
      const result = yield* durable.ask(options.prompt)
      return {
        session,
        result,
      }
    }

    case "pair/session/continue": {
      return yield* durable.continueSession()
    }

    case "pair/session/list": {
      return yield* durable.listSessions()
    }

    case "pair/session/resume": {
      const [options] = yield* decodeResumeSessionArgs(args).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      return yield* durable.resumeSession(options.conversationId)
    }

    case "pair/session/transcript": {
      return yield* durable.getTranscript()
    }

    case "pair/prototype/steps": {
      return yield* durable.getPrototypeSteps()
    }

    case "pair/ask": {
      const [prompt] = yield* decodeAskArgs(args).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      return yield* durable.ask(prompt)
    }

    case "pair/abort": {
      yield* durable.abort()
      return { ok: true }
    }

    default: {
      return yield* new UnknownRpcMethodError({ method })
    }
  }
})

const dispatchNotification = Effect.fn("RpcRouter.dispatchNotification")(function*(
  method: string,
  args: ReadonlyArray<unknown>
) {
  const durable = yield* DurableService
  const nvim = yield* NeovimService

  switch (method) {
    case "pair/session/prompt_async": {
      const [options] = yield* decodeSessionPromptArgs(args).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      const session = yield* durable.startSession({
        repoDir: options.repoDir,
        name: options.name,
        forceNew: options.forceNew,
        prototype: options.prototype,
      })
      yield* nvim.emitEvent("session_ready", session)
      yield* nvim.emitEvent("ask_started", { prompt: options.prompt })
      const result = yield* durable.ask(options.prompt)
      yield* nvim.emitEvent("ask_completed", result)
      return
    }

    case "pair/ask_async": {
      const [prompt] = yield* decodeAskArgs(args).pipe(
        Effect.mapError((error) => new RpcDecodeError({ method, message: error.message }))
      )
      yield* nvim.emitEvent("ask_started", { prompt })
      const result = yield* durable.ask(prompt)
      yield* nvim.emitEvent("ask_completed", result)
      return
    }

    case "pair/abort": {
      yield* durable.abort()
      yield* nvim.emitEvent("aborted", {})
      return
    }

    default: {
      yield* Effect.logWarning(`Ignoring unknown RPC notification: ${method}`)
    }
  }
})

const handleMessage = Effect.fn("RpcRouter.handleMessage")(function*(message: RpcMessage) {
  const nvim = yield* NeovimService

  if (message.kind === "request") {
    const exit = yield* Effect.exit(dispatchRequest(message.method, message.args))
    if (Exit.isSuccess(exit)) {
      message.resp.send(exit.value, false)
    } else {
      message.resp.send(Cause.pretty(exit.cause), true)
    }
    return
  }

  yield* dispatchNotification(message.method, message.args).pipe(
    Effect.catch((error) =>
      Effect.gen(function*() {
        yield* Effect.logError(`RPC notification ${message.method} failed`, error)
        yield* nvim.emitEvent("error", { method: message.method, error: String(error) }).pipe(Effect.ignore)
      })
    )
  )
})

export const serveNeovimRpc = Effect.gen(function*() {
  const nvim = yield* NeovimService
  const durable = yield* DurableService
  yield* Effect.logInfo("pair.nvim RPC server attached")

  yield* Effect.forkScoped(
    Stream.fromQueue(durable.prototypeSteps).pipe(
      Stream.runForEach((step) =>
        nvim.emitEvent("prototype_step", step).pipe(Effect.ignore)
      )
    )
  )

  yield* Stream.fromQueue(nvim.incoming).pipe(
    Stream.runForEach((message) => Effect.forkScoped(handleMessage(message)).pipe(Effect.asVoid))
  )

  yield* Effect.logInfo("pair.nvim RPC client disconnected, shutting down")
})
