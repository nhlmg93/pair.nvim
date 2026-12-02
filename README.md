# pair.nvim

Neovim plugin built with TypeScript, [Effect](https://effect.website), [Pi Durable](https://github.com/earendil-works/pi), the official [`neovim`](https://github.com/neovim/node-client) Msgpack-RPC client, and [tsdown](https://tsdown.dev) (Rolldown).

## Architecture

- **Lua frontend (`plugin/pair.lua`, `lua/pair/`)** spawns `node dist/index.mjs` with `vim.fn.jobstart(..., { rpc = true })` and talks to it over Msgpack-RPC (`rpcrequest` / `rpcnotify`).
- **Effect backend (`src/`)** composes scoped services (`PairConfig`, `NeovimService`, `DurableService`) and runs the RPC router on `NodeRuntime.runMain` with stderr-only logging (keeping `stdout` dedicated to Msgpack-RPC).
- **Pi Durable (`src/services/durable.ts`)** opens a SQLite-backed `Harness` (`openNodeSqliteStorage`), resumes interrupted tasks on startup, and registers a sample replay-safe Neovim tool (`nvim_get_current_buffer`).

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
    -- provider = "anthropic",
    -- model_id = "claude-sonnet-4-6",
    -- db_path = vim.fn.stdpath("data") .. "/pair/durable.sqlite",
    -- debug = false,
  },
}
```

## Commands

- `:PairPing` — Verify the Node RPC backend is alive.
- `:PairStatus` — Inspect the Pi Durable scheduler, live tasks, and storage path.
- `:PairAsk <prompt>` — Submit a prompt to the durable root conversation asynchronously.
- `:PairAbort` — Abort the active durable run.
- `:PairStop` — Gracefully stop the Node RPC backend.
