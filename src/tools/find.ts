import * as path from "node:path"
import { defineTool } from "@earendil-works/pi-durable"

const DEFAULT_LIMIT = 200
const IGNORED_DIRS = new Set([".git", "node_modules"])

const findParameters = {
  type: "object",
  properties: {
    pattern: {
      type: "string",
      description: "Glob pattern to match file paths relative to the search directory (e.g. '**/*.ts', '*.lua').",
    },
    path: {
      type: "string",
      description: "Directory to search in, relative to the workspace cwd (default: '.').",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 1000,
      description: "Maximum number of matching paths to return (default: 200).",
    },
  },
  required: ["pattern"],
  additionalProperties: false,
} as const

interface FindArgs {
  readonly pattern: string
  readonly path?: string
  readonly limit?: number
}

export function createFindTool() {
  return defineTool({
    name: "find",
    description: "Find files by glob pattern in the workspace (skips .git and node_modules).",
    replay: "safe",
    parameters: findParameters,
    async execute(rawArgs, api, context) {
      const args = rawArgs as FindArgs
      const env = api.env
      if (!env) {
        return {
          isError: true,
          output: [{ type: "text", text: "Execution environment is not configured." }],
        }
      }

      const rootInput = args.path ?? "."
      const resolvedRoot = await env.absolutePath(rootInput, context)
      if (!resolvedRoot.ok) {
        return {
          isError: true,
          output: [{ type: "text", text: `Cannot resolve search path '${rootInput}': ${resolvedRoot.error.message}` }],
        }
      }

      const rootDir = resolvedRoot.value
      const limit = Math.min(Math.max(args.limit ?? DEFAULT_LIMIT, 1), 1000)
      const matches: string[] = []
      let truncated = false

      const queue: string[] = [rootDir]
      while (queue.length > 0 && !truncated) {
        if (context.abortSignal?.aborted) {
          return {
            isError: true,
            output: [{ type: "text", text: "Search aborted." }],
          }
        }

        const currentDir = queue.shift()!
        const listed = await env.listDir(currentDir, context)
        if (!listed.ok) {
          continue
        }

        for (const entry of listed.value) {
          if (entry.kind === "directory") {
            if (!IGNORED_DIRS.has(entry.name)) {
              queue.push(entry.path)
            }
            continue
          }

          const relPath = path.relative(rootDir, entry.path).split(path.sep).join("/")
          if (path.matchesGlob(relPath, args.pattern) || path.matchesGlob(entry.name, args.pattern)) {
            matches.push(relPath)
            if (matches.length >= limit) {
              truncated = true
              break
            }
          }
        }
      }

      matches.sort()
      const text = matches.length === 0 ? "No files found." : matches.join("\n")

      return {
        output: [{ type: "text", text }],
        diagnostics: truncated
          ? [{ severity: "info", message: `Results truncated to ${limit} matches.`, code: "truncated" }]
          : [],
      }
    },
  })
}
