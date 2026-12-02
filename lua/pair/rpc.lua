local M = {}

local state = {
  job_id = nil,
  opts = {},
  listeners = {},
}

local function plugin_root()
  local source = debug.getinfo(1, "S").source:sub(2)
  return vim.fn.fnamemodify(source, ":p:h:h:h")
end

local function build_env(opts)
  local env = {
    PAIR_CWD = opts.cwd or vim.fn.getcwd(),
  }
  if opts.data_dir then
    env.PAIR_DATA_DIR = opts.data_dir
  end
  if opts.db_path then
    env.PAIR_DB_PATH = opts.db_path
  end
  if opts.provider then
    env.PAIR_PROVIDER = opts.provider
  end
  if opts.model_id then
    env.PAIR_MODEL_ID = opts.model_id
  end
  if opts.api_key then
    env.PAIR_API_KEY = opts.api_key
  end
  if opts.instructions then
    env.PAIR_INSTRUCTIONS = opts.instructions
  end
  if opts.try_bin then
    env.PAIR_TRY_BIN = opts.try_bin
  end
  if opts.try_path then
    env.PAIR_TRY_PATH = opts.try_path
  end
  return env
end

function M.configure(opts)
  state.opts = vim.tbl_deep_extend("force", state.opts, opts or {})
end

function M.is_running()
  return state.job_id ~= nil and vim.fn.jobwait({ state.job_id }, 0)[1] == -1
end

function M.start(opts)
  if opts then
    M.configure(opts)
  end

  if M.is_running() then
    return state.job_id
  end

  local root = plugin_root()
  local entry = root .. "/dist/index.mjs"
  if vim.fn.filereadable(entry) == 0 then
    error("pair.nvim backend bundle not found at " .. entry .. ". Run `pnpm build` first.")
  end

  local node_bin = state.opts.node_bin or "node"
  local job_opts = {
    rpc = true,
    on_stderr = function(_, data)
      if not data then
        return
      end
      for _, line in ipairs(data) do
        if line ~= "" and state.opts.debug then
          vim.schedule(function()
            require("pair.ui").notify("[pair.nvim] " .. line, vim.log.levels.DEBUG)
          end)
        end
      end
    end,
    on_exit = function(_, code)
      state.job_id = nil
      if code ~= 0 and state.opts.debug then
        vim.schedule(function()
          require("pair.ui").notify("[pair.nvim] backend exited with code " .. tostring(code), vim.log.levels.WARN)
        end)
      end
    end,
  }

  local env = build_env(state.opts)
  if env then
    job_opts.env = env
  end

  local job_id = vim.fn.jobstart({ node_bin, entry }, job_opts)
  if job_id <= 0 then
    error("pair.nvim failed to start node backend (code " .. tostring(job_id) .. ")")
  end

  state.job_id = job_id
  return job_id
end

function M.stop()
  if M.is_running() then
    vim.fn.jobstop(state.job_id)
  end
  state.job_id = nil
end

function M.request(method, ...)
  local job_id = M.start()
  return vim.fn.rpcrequest(job_id, method, ...)
end

function M.notify(method, ...)
  local job_id = M.start()
  vim.fn.rpcnotify(job_id, method, ...)
end

function M.on(event, handler)
  state.listeners[event] = state.listeners[event] or {}
  table.insert(state.listeners[event], handler)
end

function M._on_event(event, payload)
  local handlers = state.listeners[event]
  if not handlers then
    return
  end
  for _, handler in ipairs(handlers) do
    vim.schedule(function()
      handler(payload)
    end)
  end
end

return M
