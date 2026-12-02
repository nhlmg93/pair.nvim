import { execFile } from "node:child_process"
import * as path from "node:path"
import { promisify } from "node:util"
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable"
import { createEditTool, createWriteTool } from "@earendil-works/pi-durable/tools"

const execFileAsync = promisify(execFile)

export interface PrototypeStepCommit {
  readonly conversationId: number
  readonly tool: "write" | "edit"
  readonly path: string
  readonly summary: string
  readonly baseSha: string
  readonly commitSha: string
  readonly lnum: number
  readonly worktreePath: string
  readonly createdAt: number
}

export interface PrototypeToolsCallbacks {
  readonly onCommit: (
    step: PrototypeStepCommit,
    api: Parameters<ToolRegistration["execute"]>[1],
    context: Parameters<ToolRegistration["execute"]>[2]
  ) => Promise<void>
}

function parseFirstChangedLine(diffOutput: string): number {
  const match = diffOutput.match(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/m)
  if (!match || !match[1]) {
    return 1
  }
  const line = Number.parseInt(match[1], 10)
  return Number.isFinite(line) && line > 0 ? line : 1
}

async function git(cwd: string, args: ReadonlyArray<string>, signal?: AbortSignal): Promise<string> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: process.env.GIT_AUTHOR_NAME || "Pair Prototype",
    GIT_AUTHOR_EMAIL: process.env.GIT_AUTHOR_EMAIL || "pair@local",
    GIT_COMMITTER_NAME: process.env.GIT_COMMITTER_NAME || "Pair Prototype",
    GIT_COMMITTER_EMAIL: process.env.GIT_COMMITTER_EMAIL || "pair@local",
  }
  const { stdout } = await execFileAsync("git", [...args], {
    cwd,
    env,
    signal,
  })
  return stdout
}

async function hasStagedDiff(cwd: string, relPath: string, signal?: AbortSignal): Promise<boolean> {
  try {
    await execFileAsync("git", ["diff", "--cached", "--quiet", "--", relPath], { cwd, signal })
    return false
  } catch {
    return true
  }
}

async function commitWorktreeChange(
  worktreePath: string,
  targetPath: string,
  tool: "write" | "edit",
  summary: string,
  signal?: AbortSignal
): Promise<Omit<PrototypeStepCommit, "conversationId"> | null> {
  const absPath = path.isAbsolute(targetPath) ? targetPath : path.resolve(worktreePath, targetPath)
  const relPath = path.relative(worktreePath, absPath).split(path.sep).join("/")
  if (relPath.startsWith("..") || relPath.length === 0) {
    return null
  }

  const baseSha = (await git(worktreePath, ["rev-parse", "HEAD"], signal)).trim()
  await git(worktreePath, ["add", "--", relPath], signal)

  const changed = await hasStagedDiff(worktreePath, relPath, signal)
  if (!changed) {
    return null
  }

  const cleanSummary = summary.replace(/\s+/g, " ").trim() || `${tool} ${relPath}`
  await git(worktreePath, ["commit", "-m", cleanSummary, "--", relPath], signal)
  const commitSha = (await git(worktreePath, ["rev-parse", "HEAD"], signal)).trim()

  const diffOut = await git(worktreePath, ["diff", "-U0", baseSha, commitSha, "--", relPath], signal)
  const lnum = parseFirstChangedLine(diffOut)

  return {
    tool,
    path: relPath,
    summary: cleanSummary,
    baseSha,
    commitSha,
    lnum,
    worktreePath,
    createdAt: Date.now(),
  }
}

function withSummarySchema(baseParameters: object): object {
  const schema = structuredClone(baseParameters) as {
    properties?: Record<string, unknown>
    required?: string[]
  }
  schema.properties = {
    ...(schema.properties ?? {}),
    summary: {
      type: "string",
      description:
        "Required short commit-style summary (max ~72 chars) describing what this change does, shown in the user's quickfix list.",
    },
  }
  const existingRequired = Array.isArray(schema.required) ? schema.required : []
  schema.required = existingRequired.includes("summary") ? existingRequired : [...existingRequired, "summary"]
  return schema
}

function wrapMutatingTool(
  baseTool: ToolRegistration,
  toolKind: "write" | "edit",
  callbacks: PrototypeToolsCallbacks
): ToolRegistration {
  return defineTool({
    name: baseTool.name,
    description: `${baseTool.description} Always provide a concise 'summary' describing what this change does; each change is recorded as a commit in the prototype worktree.`,
    executionMode: "sequential",
    parameters: withSummarySchema(baseTool.parameters),
    prepareArguments(rawArgs) {
      if (!rawArgs || typeof rawArgs !== "object" || Array.isArray(rawArgs)) {
        return rawArgs
      }
      const { summary, ...rest } = rawArgs as Record<string, unknown>
      const prepared = baseTool.prepareArguments ? baseTool.prepareArguments(rest) : rest
      if (prepared && typeof prepared === "object" && !Array.isArray(prepared)) {
        return { ...(prepared as Record<string, unknown>), summary }
      }
      return rawArgs
    },
    async execute(rawArgs, api, context) {
      const record = rawArgs as Record<string, unknown>
      const summary = typeof record.summary === "string" ? record.summary : ""
      const targetPath = typeof record.path === "string" ? record.path : ""
      const { summary: _summary, ...delegatedArgs } = record

      const result = await baseTool.execute(delegatedArgs, api, context)
      if ("kind" in result || result.isError) {
        return result
      }

      const worktreePath = api.env?.cwd
      if (worktreePath && targetPath) {
        try {
          const committed = await commitWorktreeChange(
            worktreePath,
            targetPath,
            toolKind,
            summary,
            context.abortSignal
          )
          if (committed) {
            await callbacks.onCommit(
              {
                conversationId: api.conversationId,
                ...committed,
              },
              api,
              context
            )
          }
        } catch (err) {
          process.stderr.write(`[pair.nvim] prototype auto-commit failed for ${targetPath}: ${String(err)}\n`)
        }
      }

      return result
    },
  })
}

export function createPrototypeMutatingTools(callbacks: PrototypeToolsCallbacks): {
  readonly writeTool: ToolRegistration
  readonly editTool: ToolRegistration
} {
  const baseWrite = createWriteTool() as unknown as ToolRegistration
  const baseEdit = createEditTool() as unknown as ToolRegistration
  return {
    writeTool: wrapMutatingTool(baseWrite, "write", callbacks),
    editTool: wrapMutatingTool(baseEdit, "edit", callbacks),
  }
}
