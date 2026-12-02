local rpc = require("pair.rpc")

local M = {}

local defaults = {
  node_bin = "node",
  data_dir = nil,
  db_path = nil,
  cwd = nil,
  try_bin = nil,
  try_path = nil,
  provider = nil,
  model_id = nil,
  api_key = nil,
  instructions = nil,
  debug = false,
}

local initialized = false

local function notify_session(session)
  local verb = session.created and "Started" or "Attached to"
  vim.notify(
    string.format(
      "%s Pair session #%s (%s/%s) in %s",
      verb,
      tostring(session.conversationId),
      tostring(session.provider),
      tostring(session.modelId),
      tostring(session.worktreePath)
    ),
    vim.log.levels.INFO,
    { title = "pair.nvim" }
  )
end

local function ensure_listeners()
  if initialized then
    return
  end
  initialized = true

  rpc.on("session_ready", function(session)
    if session then
      notify_session(session)
    end
  end)

  rpc.on("ask_started", function()
    vim.notify("pair.nvim: thinking...", vim.log.levels.INFO)
  end)

  rpc.on("ask_completed", function(result)
    local reply = (result and result.reply and result.reply ~= "") and result.reply or "(empty reply)"
    vim.notify(reply, vim.log.levels.INFO, { title = "pair.nvim" })
  end)

  rpc.on("aborted", function()
    vim.notify("pair.nvim: aborted active run", vim.log.levels.WARN)
  end)

  rpc.on("error", function(payload)
    vim.notify("pair.nvim error: " .. vim.inspect(payload), vim.log.levels.ERROR)
  end)
end

local function build_session_payload(opts)
  opts = opts or {}
  local payload = {
    repoDir = opts.repo_dir or vim.fn.getcwd(),
  }
  if opts.name and opts.name ~= "" then
    payload.name = opts.name
  end
  if opts.force_new then
    payload.forceNew = true
  end
  return payload
end

function M.setup(opts)
  local merged = vim.tbl_deep_extend("force", defaults, opts or {})
  rpc.configure(merged)
  ensure_listeners()
end

function M.ping()
  ensure_listeners()
  return rpc.request("pair/ping")
end

function M.status()
  ensure_listeners()
  return rpc.request("pair/status")
end

function M.start_session(opts)
  ensure_listeners()
  return rpc.request("pair/session/start", build_session_payload(opts))
end

function M.pair(prompt, opts)
  ensure_listeners()
  local trimmed = prompt and vim.trim(prompt) or ""
  if trimmed == "" then
    local session = M.start_session(opts)
    notify_session(session)
    return session
  end

  local payload = build_session_payload(opts)
  payload.prompt = trimmed
  rpc.notify("pair/session/prompt_async", payload)
end

function M.pair_sync(prompt, opts)
  ensure_listeners()
  local payload = build_session_payload(opts)
  payload.prompt = vim.trim(prompt or "")
  return rpc.request("pair/session/prompt", payload)
end

function M.ask(prompt)
  ensure_listeners()
  rpc.notify("pair/ask_async", prompt)
end

function M.ask_sync(prompt)
  ensure_listeners()
  return rpc.request("pair/ask", prompt)
end

function M.abort()
  ensure_listeners()
  return rpc.request("pair/abort")
end

function M.stop()
  rpc.stop()
end

return M
