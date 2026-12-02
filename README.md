# pair.nvim

Neovim plugin built with TypeScript, [Effect](https://effect.website), [Pi Durable](https://github.com/earendil-works/pi), the official [`neovim`](https://github.com/neovim/node-client) Msgpack-RPC client, and [tsdown](https://tsdown.dev) (Rolldown).

## Architecture

- **Lua frontend (`plugin/pair.lua`, `lua/pair/`)** spawns `node dist/index.mjs` with `vim.fn.jobstart(..., { rpc = true })` and talks to it over Msgpack-RPC (`rpcrequest` / `rpcnotify`).
- **Effect backend (`src/`)** composes scoped services (`PairConfig`, `NeovimService`, `DurableService`) and runs the RPC router on `NodeRuntime.runMain` with stderr-only logging (keeping `stdout` dedicated to Msgpack-RPC).
- **Self-contained Pi Durable (`src/services/durable.ts`)** runs completely isolated from the system's Pi configuration:
  - Uses its own `PAIR_DATA_DIR` / SQLite database (`openNodeSqliteStorage`), `InMemoryCredentialStore`, and `InMemoryModelsStore`.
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

- `:Pair [name]` — Create a `try` worktree from the current git repo and establish a Pi Durable session in it (reattaches if already active; use `:Pair!` or pass a name to start a new session).
- `:PairContinue` — Continue the most recent Pair session left off (persisted in Pi Durable SQLite across restarts).
- `:PairResume` — Open a `vim.ui.select` picker to choose and resume a past Pair session.
- `:PairPing` — Verify the Node RPC backend is alive.
- `:PairStatus` — Inspect the Pi Durable scheduler, active session, enabled tools, cwd, and storage path.
- `:PairAsk <prompt>` — Submit a prompt to the active Pair session asynchronously.
- `:PairAbort` — Abort the active durable run.
- `:PairStop` — Gracefully stop the Node RPC backend.
