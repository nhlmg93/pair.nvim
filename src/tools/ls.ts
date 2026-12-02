import { defineTool } from "@earendil-works/pi-durable"

const DEFAULT_LIMIT = 500

const lsParameters = {
  type: "object",
  properties: {
    path: {
      type: "string",
      description: "Directory path to list, relative to the workspace cwd (default: '.').",
    },
    limit: {
      type: "integer",
      minimum: 1,
      maximum: 2000,
      description: "Maximum number of entries to return (default: 500).",
    },
  },
  additionalProperties: false,
} as const

interface LsArgs {
  readonly path?: string
  readonly limit?: number
}

export function createLsTool() {
  return defineTool({
    name: "ls",
    description: "List files and directories in a directory (sorted alphabetically, with '/' suffix for directories).",
    replay: "safe",
    parameters: lsParameters,
    async execute(rawArgs, api, context) {
      const args = rawArgs as LsArgs
      const env = api.env
      if (!env) {
        return {
          isError: true,
          output: [{ type: "text", text: "Execution environment is not configured." }],
        }
      }

      const targetInput = args.path ?? "."
      const resolved = await env.absolutePath(targetInput, context)
      if (!resolved.ok) {
        return {
          isError: true,
          output: [{ type: "text", text: `Cannot resolve path '${targetInput}': ${resolved.error.message}` }],
        }
      }

      const listed = await env.listDir(resolved.value, context)
      if (!listed.ok) {
        return {
          isError: true,
          output: [{ type: "text", text: `Cannot list directory '${targetInput}': ${listed.error.message}` }],
        }
      }

      const limit = Math.min(Math.max(args.limit ?? DEFAULT_LIMIT, 1), 2000)
      const sorted = [...listed.value].sort((a, b) => a.name.localeCompare(b.name))
      const truncated = sorted.length > limit
      const entries = sorted.slice(0, limit).map((entry) => (entry.kind === "directory" ? `${entry.name}/` : entry.name))
      const text = entries.length === 0 ? "(empty directory)" : entries.join("\n")

      return {
        output: [{ type: "text", text }],
        diagnostics: truncated
          ? [{ severity: "info", message: `Results truncated to ${limit} entries.`, code: "truncated" }]
          : [],
      }
    },
  })
}
