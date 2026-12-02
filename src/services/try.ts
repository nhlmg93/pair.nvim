import { execFile } from "node:child_process"
import * as fs from "node:fs/promises"
import * as path from "node:path"
import { promisify } from "node:util"
import { Context, Effect, Layer } from "effect"
import { PairConfig } from "../config.ts"
import { TryWorktreeError } from "../errors.ts"

const execFileAsync = promisify(execFile)

export interface CreateWorktreeOptions {
  readonly repoDir: string
  readonly name?: string | undefined
}

export interface WorktreeInfo {
  readonly path: string
  readonly repoRoot: string
  readonly name: string
}

export interface TryServiceShape {
  readonly createWorktree: (options: CreateWorktreeOptions) => Effect.Effect<WorktreeInfo, TryWorktreeError>
}

function sanitizedTryEnv(tryPath: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, TRY_PATH: tryPath }
  // Prevent `try` from emitting terminal/pane title mutation commands when run headlessly.
  delete env.HERDR_ENV
  delete env.HERDR_PANE_ID
  delete env.HERDR_WORKSPACE_ID
  delete env.CMUX_SOCKET_PATH
  delete env.CMUX_BUNDLE_ID
  return env
}

export class TryService extends Context.Service<TryService, TryServiceShape>()("pair.nvim/services/TryService") {
  static readonly layer = Layer.effect(
    TryService,
    Effect.gen(function*() {
      const config = yield* PairConfig

      const createWorktree = Effect.fn("TryService.createWorktree")(function*(options: CreateWorktreeOptions) {
        return yield* Effect.tryPromise({
          try: async (signal) => {
            const repoRootResult = await execFileAsync(
              "git",
              ["-C", options.repoDir, "rev-parse", "--show-toplevel"],
              { signal }
            )
            const repoRoot = repoRootResult.stdout.trim()
            if (!repoRoot) {
              throw new Error(`Not inside a git repository: ${options.repoDir}`)
            }

            await fs.mkdir(config.tryPath, { recursive: true })

            const tryArgs = ["exec", "--path", config.tryPath, "worktree", repoRoot]
            const trimmedName = options.name?.trim()
            if (trimmedName && trimmedName.length > 0) {
              tryArgs.push(trimmedName)
            }

            const env = sanitizedTryEnv(config.tryPath)
            const { stdout: emittedScript } = await execFileAsync(config.tryBin, tryArgs, {
              cwd: repoRoot,
              env,
              signal,
            })

            if (!emittedScript.trim()) {
              throw new Error("try CLI returned an empty worktree script")
            }

            const { stdout: execStdout } = await execFileAsync(
              "/usr/bin/env",
              ["sh", "-e", "-c", `${emittedScript}\npwd`],
              {
                cwd: repoRoot,
                env,
                signal,
              }
            )

            const lines = execStdout
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0)
            const worktreePath = lines[lines.length - 1]
            if (!worktreePath) {
              throw new Error("Failed to determine created worktree path from try CLI")
            }

            // Confirm git worktree was actually created (a worktree has a `.git` file/entry).
            await fs.access(path.join(worktreePath, ".git"))

            return {
              path: worktreePath,
              repoRoot,
              name: path.basename(worktreePath),
            }
          },
          catch: (cause) =>
            new TryWorktreeError({
              message: cause instanceof Error ? cause.message : String(cause),
              cause,
            }),
        })
      })

      return TryService.of({ createWorktree })
    })
  )
}
