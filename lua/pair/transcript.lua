local rpc = require("pair.rpc")

local M = {}

local ns = vim.api.nvim_create_namespace("pair_transcript")

local state = {
  buf = nil,
  win = nil,
  last_transcript = nil,
}

local function setup_highlights()
  vim.api.nvim_set_hl(0, "PairTranscriptDivider", { default = true, link = "WinSeparator" })
  vim.api.nvim_set_hl(0, "PairTranscriptUser", { default = true, link = "DiagnosticInfo" })
  vim.api.nvim_set_hl(0, "PairTranscriptUserBar", { default = true, link = "DiagnosticInfo" })
  vim.api.nvim_set_hl(0, "PairTranscriptAssistant", { default = true, link = "DiagnosticOk" })
  vim.api.nvim_set_hl(0, "PairTranscriptTool", { default = true, link = "Comment" })
  vim.api.nvim_set_hl(0, "PairTranscriptToolError", { default = true, link = "DiagnosticError" })
  vim.api.nvim_set_hl(0, "PairTranscriptError", { default = true, link = "DiagnosticError" })
  vim.api.nvim_set_hl(0, "PairTranscriptStatus", { default = true, link = "DiagnosticHint" })
end

local function is_nil(value)
  return value == nil or value == vim.NIL
end

local function split_lines(text)
  return vim.split(tostring(text or ""), "\n", { plain = true })
end

local function strip_markdown_emphasis(text)
  return tostring(text or ""):gsub("%*%*([^%*]+)%*%*", "%1")
end

local function format_chat(transcript, width)
  local lines = {}
  local highlights = {}
  local messages = (transcript and not is_nil(transcript.messages)) and transcript.messages or {}
  local rule = string.rep("─", math.max((width or 80) - 2, 24))

  local function add_line(text, hl, col_end)
    table.insert(lines, text)
    if hl then
      table.insert(highlights, {
        line = #lines - 1,
        hl = hl,
        col_start = 0,
        col_end = col_end or #text,
      })
    end
  end

  local idx = 1
  local seen_any = false
  while idx <= #messages do
    local msg = messages[idx]

    if msg.role == "user" then
      if seen_any then
        add_line("")
        add_line(rule, "PairTranscriptDivider")
        add_line("")
      end
      seen_any = true

      add_line("● You", "PairTranscriptUser")
      for _, line in ipairs(split_lines(msg.text)) do
        add_line("│ " .. line, "PairTranscriptUserBar", #"│")
      end
      idx = idx + 1
    elseif msg.role == "tool" then
      if seen_any then
        add_line("")
      end
      seen_any = true

      local tool_end = idx
      while tool_end + 1 <= #messages and messages[tool_end + 1].role == "tool" do
        tool_end = tool_end + 1
      end

      for t = idx, tool_end do
        local tool_msg = messages[t]
        local branch = (t == tool_end) and "└─ " or "├─ "
        local hl = tool_msg.isError and "PairTranscriptToolError" or "PairTranscriptTool"
        add_line("  " .. branch .. strip_markdown_emphasis(tool_msg.text), hl)
      end

      idx = tool_end + 1
    elseif msg.role == "error" then
      if seen_any then
        add_line("")
      end
      seen_any = true

      add_line("✖ Error", "PairTranscriptError")
      for _, line in ipairs(split_lines(msg.text)) do
        add_line(line, "PairTranscriptError")
      end
      idx = idx + 1
    else
      if seen_any then
        add_line("")
      end
      seen_any = true

      add_line("◆ Pair", "PairTranscriptAssistant")
      for _, line in ipairs(split_lines(msg.text)) do
        add_line(line)
      end
      idx = idx + 1
    end
  end

  if transcript and transcript.running then
    if seen_any then
      add_line("")
    end
    if not is_nil(transcript.partial) and transcript.partial ~= "" then
      add_line("◆ Pair", "PairTranscriptAssistant")
      for _, line in ipairs(split_lines(transcript.partial)) do
        add_line(line)
      end
      add_line("")
      add_line("… Thinking", "PairTranscriptStatus")
    else
      add_line("… Thinking", "PairTranscriptStatus")
    end
  elseif #lines == 0 then
    add_line("No messages in this session yet.", "PairTranscriptStatus")
  end

  return lines, highlights
end

local function apply_highlights(buf, highlights)
  vim.api.nvim_buf_clear_namespace(buf, ns, 0, -1)
  for _, h in ipairs(highlights) do
    vim.api.nvim_buf_set_extmark(buf, ns, h.line, h.col_start, {
      end_col = h.col_end,
      hl_group = h.hl,
      priority = 200,
    })
  end
end

local function ensure_buf()
  if state.buf and vim.api.nvim_buf_is_valid(state.buf) then
    return state.buf
  end

  setup_highlights()

  local buf = vim.api.nvim_create_buf(false, true)
  pcall(vim.api.nvim_buf_set_name, buf, "pair://transcript")
  vim.bo[buf].buftype = "nofile"
  vim.bo[buf].bufhidden = "hide"
  vim.bo[buf].swapfile = false
  vim.bo[buf].filetype = "markdown"
  vim.bo[buf].modifiable = false

  vim.keymap.set("n", "q", function()
    M.close()
  end, { buffer = buf, silent = true, desc = "Close Pair transcript window" })

  vim.keymap.set("n", "r", function()
    M.refresh()
  end, { buffer = buf, silent = true, desc = "Refresh Pair transcript" })

  state.buf = buf
  return buf
end

local function render(transcript)
  state.last_transcript = transcript
  local buf = ensure_buf()
  local width = (state.win and vim.api.nvim_win_is_valid(state.win)) and vim.api.nvim_win_get_width(state.win)
    or vim.o.columns
  local lines, highlights = format_chat(transcript, width)

  vim.bo[buf].modifiable = true
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].modifiable = false
  apply_highlights(buf, highlights)

  if state.win and vim.api.nvim_win_is_valid(state.win) then
    local session_label = transcript and ("#" .. tostring(transcript.conversationId)) or ""
    local model_label = transcript and (tostring(transcript.provider) .. "/" .. tostring(transcript.modelId)) or ""
    local running_label = (transcript and transcript.running) and " · thinking..." or ""
    vim.wo[state.win].winbar = string.format(" Pair Transcript %s · %s%s", session_label, model_label, running_label)

    local last_line = math.max(#lines, 1)
    pcall(vim.api.nvim_win_set_cursor, state.win, { last_line, 0 })
  end
end

local function ensure_win(buf)
  if state.win and vim.api.nvim_win_is_valid(state.win) then
    vim.api.nvim_win_set_buf(state.win, buf)
    return state.win
  end

  local height = math.max(math.floor(vim.o.lines * 0.35), 10)
  vim.cmd("botright " .. tostring(height) .. "split")
  local win = vim.api.nvim_get_current_win()
  vim.api.nvim_win_set_buf(win, buf)

  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  vim.wo[win].number = false
  vim.wo[win].relativenumber = false
  vim.wo[win].signcolumn = "no"
  vim.wo[win].cursorline = false

  vim.api.nvim_create_autocmd("WinResized", {
    buffer = buf,
    callback = function()
      if state.win and vim.api.nvim_win_is_valid(state.win) and state.last_transcript then
        render(state.last_transcript)
      end
    end,
  })

  state.win = win
  return win
end

function M.is_open()
  return state.win ~= nil and vim.api.nvim_win_is_valid(state.win)
end

function M.refresh()
  local transcript = rpc.request("pair/session/transcript")
  render(transcript)
  return transcript
end

function M.refresh_if_open()
  if not M.is_open() then
    return
  end
  vim.schedule(function()
    if M.is_open() then
      pcall(M.refresh)
    end
  end)
end

function M.open()
  local buf = ensure_buf()
  local win = ensure_win(buf)
  vim.api.nvim_set_current_win(win)
  local transcript = M.refresh()
  return {
    buf = buf,
    win = win,
    transcript = transcript,
  }
end

function M.close()
  if state.win and vim.api.nvim_win_is_valid(state.win) then
    vim.api.nvim_win_close(state.win, true)
  end
  state.win = nil
end

return M
