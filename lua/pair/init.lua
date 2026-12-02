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

local function is_nil(value)
  return value == nil or value == vim.NIL
end

local function notify_session(verb, session)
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
  return rpc.request("pair/session/start", payload)
end

function M.list_sessions()
  ensure_listeners()
  local res = rpc.request("pair/session/list")
  if is_nil(res) then
    return {}
  end
  return res
end

function M.continue_session()
  ensure_listeners()
  local res = rpc.request("pair/session/continue")
  if is_nil(res) then
    return nil
  end
  return res
end

function M.resume_session(conversation_id)
  ensure_listeners()
  local res = rpc.request("pair/session/resume", {
    conversationId = conversation_id,
  })
  if is_nil(res) then
    return nil
  end
  return res
end

function M.pick_session()
  local sessions = M.list_sessions()
  if #sessions == 0 then
    vim.notify("No past Pair sessions found. Run :Pair to start one.", vim.log.levels.WARN, { title = "pair.nvim" })
    return
  end

  vim.ui.select(sessions, {
    prompt = "Resume Pair session:",
    format_item = function(item)
      local tag = item.active and " [active]" or ""
      local summary = (not is_nil(item.lastPrompt) and item.lastPrompt ~= "")
          and item.lastPrompt
        or item.worktreePath
      return string.format(
        "#%s %s%s (%s/%s) - %s",
        tostring(item.conversationId),
        tostring(item.name),
        tag,
        tostring(item.provider),
        tostring(item.modelId),
        tostring(summary)
      )
    end,
  }, function(choice)
    if not choice then
      return
    end
    local resumed = M.resume_session(choice.conversationId)
    if not resumed then
      vim.notify(
        string.format("Pair session #%s is no longer available.", tostring(choice.conversationId)),
        vim.log.levels.ERROR,
        { title = "pair.nvim" }
      )
      return
    end
    notify_session("Resumed", resumed)
  end)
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

M._notify_session = notify_session

return M
