local prototype = require("pair.prototype")
local transcript_ui = require("pair.transcript")
local rpc = require("pair.rpc")
local ui = require("pair.ui")

local M = {}

local defaults = {
  node_bin = "node",
  ui = nil, -- "snacks" | "mini" | nil (command-line only)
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
  local label = session.prototype and "Pair Prototype" or "Pair"
  ui.notify(
    string.format(
      "%s %s session #%s (%s/%s) in %s",
      verb,
      label,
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
      local verb = session.created and "Started" or "Attached to"
      notify_session(verb, session)
    end
    transcript_ui.refresh_if_open()
  end)

  rpc.on("ask_started", function()
    ui.notify("pair.nvim: thinking...", vim.log.levels.INFO, { title = "pair.nvim" })
    transcript_ui.refresh_if_open()
  end)

  rpc.on("ask_completed", function(result)
    if result and not is_nil(result.error) and result.error ~= "" then
      ui.notify("pair.nvim error: " .. tostring(result.error), vim.log.levels.ERROR, { title = "pair.nvim" })
    else
      local reply = (result and result.reply and result.reply ~= "") and result.reply or "(empty reply)"
      ui.notify(reply, vim.log.levels.INFO, { title = "pair.nvim" })
    end
    transcript_ui.refresh_if_open()
  end)

  rpc.on("aborted", function()
    ui.notify("pair.nvim: aborted active run", vim.log.levels.WARN, { title = "pair.nvim" })
    transcript_ui.refresh_if_open()
  end)

  rpc.on("error", function(payload)
    ui.notify("pair.nvim error: " .. vim.inspect(payload), vim.log.levels.ERROR, { title = "pair.nvim" })
    transcript_ui.refresh_if_open()
  end)

  rpc.on("prototype_step", function(step)
    prototype.on_step(step)
    transcript_ui.refresh_if_open()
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
  if opts.prototype then
    payload.prototype = true
  end
  return payload
end

function M.setup(opts)
  local merged = vim.tbl_deep_extend("force", defaults, opts or {})
  ui.configure(merged.ui)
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
  opts = opts or {}
  local trimmed = prompt and vim.trim(prompt) or ""

  if trimmed ~= "" then
    local payload = build_session_payload(opts)
    payload.prompt = trimmed
    rpc.notify("pair/session/prompt_async", payload)
    return
  end

  if ui.has_input() then
    local title
    if opts.prototype then
      title = opts.force_new and "New Pair Prototype" or "Pair Prototype"
    else
      title = opts.force_new and "New Pair Session" or "Pair"
    end
    return ui.input({ prompt = title }, function(value)
      local text = value and vim.trim(value) or ""
      if text == "" then
        return
      end
      local payload = build_session_payload(opts)
      payload.prompt = text
      rpc.notify("pair/session/prompt_async", payload)
    end)
  end

  local session = M.start_session(opts)
  local verb = session.created and "Started" or "Attached to"
  notify_session(verb, session)
  return session
end

function M.prototype(prompt, opts)
  opts = vim.tbl_extend("force", opts or {}, { prototype = true })
  prototype.ensure_autocmds()
  return M.pair(prompt, opts)
end

function M.prototype_sync(prompt, opts)
  opts = vim.tbl_extend("force", opts or {}, { prototype = true })
  prototype.ensure_autocmds()
  return M.pair_sync(prompt, opts)
end

function M.prototype_steps()
  ensure_listeners()
  return prototype.open_steps(true)
end

function M.prototype_diff(index)
  ensure_listeners()
  return prototype.open_diff_at(index)
end

function M.pair_sync(prompt, opts)
  ensure_listeners()
  local payload = build_session_payload(opts)
  payload.prompt = vim.trim(prompt or "")
  return rpc.request("pair/session/prompt", payload)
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
  prototype.sync_if_prototype(res)
  transcript_ui.refresh_if_open()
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
  prototype.sync_if_prototype(res)
  transcript_ui.refresh_if_open()
  return res
end

function M.open_transcript()
  ensure_listeners()
  return transcript_ui.open()
end

function M.transcript()
  ensure_listeners()
  return rpc.request("pair/session/transcript")
end

function M.pick_session()
  local sessions = M.list_sessions()
  if #sessions == 0 then
    ui.notify("No past Pair sessions found. Run :Pair to start one.", vim.log.levels.WARN, { title = "pair.nvim" })
    return
  end

  ui.select(sessions, {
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
      ui.notify(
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
