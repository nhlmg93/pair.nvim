# pair.nvim

Neovim plugin built with TypeScript, [Effect](https://effect.website), [Pi Durable](https://github.com/earendil-works/pi), the official [`neovim`](https://github.com/neovim/node-client) Msgpack-RPC client, and [tsdown](https://tsdown.dev) (Rolldown).

## Architecture

- **Lua frontend (`plugin/pair.lua`, `lua/pair/`)** spawns `node dist/index.mjs` with `vim.fn.jobstart(..., { rpc = true })` and talks to it over Msgpack-RPC (`rpcrequest` / `rpcnotify`).
- **UI adapter (`lua/pair/ui.lua`)** routes all UI (centered input box, session picker, notifications) through `"snacks"` (`snacks.nvim`) or `"mini"` (`mini.nvim`). When `ui` is unset (`nil`), no floating UI is opened and `:Pair <prompt>` runs directly from the command line.
- **Effect backend (`src/`)** composes scoped services (`PairConfig`, `TryService`, `NeovimService`, `DurableService`) and runs the RPC router on `NodeRuntime.runMain` with stderr-only logging (keeping `stdout` dedicated to Msgpack-RPC).
- **Self-contained Pi Durable (`src/services/durable.ts`)** runs isolated from the system's Pi configuration:
  - Uses its own `PAIR_DATA_DIR` / SQLite database (`openNodeSqliteStorage`), `InMemoryCredentialStore`, and `InMemoryModelsStore`.
  - Persists session metadata in a session-scoped Pi Durable document (`pair.sessions`) for `:PairContinue` and `:PairResume`.
  - Blocks `PI_*` environment variables and disables ambient credential/config file probing on disk (`~/.pi`, `~/.aws`, etc.).
  - Enables only `read`, `write`, `edit`, `find`, and `ls` tools (no `bash` / shell tool).

## Development

```bash
pnpm install
pnpm typecheck
pnpm build
```

Watch mode:

```bash
pnpm dev
```

## Neovim Setup (`lazy.nvim`)

```lua
{
  dir = "/path/to/pair.nvim",
  build = "pnpm install --frozen-lockfile && pnpm build",
  opts = {
    -- UI backend: "snacks" | "mini" | nil (nil = command-line :Pair <prompt> only)
    ui = "snacks",
    -- Optional overrides (also configurable via PAIR_* env vars):
    -- data_dir = vim.fn.stdpath("data") .. "/pair",
    -- db_path = vim.fn.stdpath("data") .. "/pair/durable.sqlite",
    -- cwd = vim.fn.getcwd(),
    -- try_bin = "try",
    -- try_path = nil, -- defaults to $TRY_PATH or ~/src/tries
    -- provider = "opencode-go",
    -- model_id = "deepseek-v4.1-flash",
    -- api_key = nil, -- or set PAIR_API_KEY / OPENCODE_API_KEY
    -- debug = false,
  },
}
```

## Commands

- `:Pair [prompt]` — When `ui` is `"snacks"` or `"mini"` and no prompt is given, opens a centered input box; submitting starts/attaches a `try` worktree session and sends the prompt immediately. When `ui` is unset (`nil`), `:Pair` starts/attaches the session and `:Pair <prompt>` sends prompts via the command line. Use `:Pair! [prompt]` to force a fresh session.
- `:PairPrototype [prompt]` — Cut a `try` worktree where every `write`/`edit` tool call requires a short commit `summary`, auto-commits in the worktree, and streams commits live into a quickfix list. Press `<CR>` on any commit in the quickfix list (or run `:PairDiff`) to open a side-by-side `:diffsplit` (`]p` / `[p` to hop between commits, `q` to close).
- `:PairSteps` — Rebuild and open the `Pair Prototype` quickfix list from Pi Durable SQLite (recovers even after closing or overwriting the quickfix list).
- `:PairDiff [n]` — Open the side-by-side diff split for the current (or `n`-th) prototype commit.
- `:PairContinue` — Continue the most recent Pair session left off (persisted in Pi Durable SQLite across restarts).
- `:PairResume` — Open a picker (`snacks.picker` / `mini.pick` / `vim.ui.select`) to choose and resume a past Pair session.
- `:PairTranscript` (alias `:PiTranscript`) — Open a lower horizontal scratch Markdown buffer showing the active session's chat and tool calls (auto-refreshes on new messages; press `r` to refresh, `q` to close).
- `:PairPing` — Verify the Node RPC backend is alive.
- `:PairStatus` — Inspect the Pi Durable scheduler, active session, enabled tools, cwd, and storage path.
- `:PairAsk <prompt>` — Submit a prompt to the active Pair session asynchronously.
- `:PairAbort` — Abort the active durable run.
- `:PairStop` — Gracefully stop the Node RPC backend.
