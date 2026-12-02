local rpc = require("pair.rpc")

local M = {}

local state = {
  buf = nil,
  win = nil,
}

local function is_nil(value)
  return value == nil or value == vim.NIL
end

local function split_lines(text)
  return vim.split(tostring(text or ""), "\n", { plain = true })
end

local function format_chat(transcript)
  local lines = {}
  local messages = (transcript and not is_nil(transcript.messages)) and transcript.messages or {}
  local prev_role = nil

  for idx, msg in ipairs(messages) do
    if msg.role == "tool" then
      if idx > 1 and prev_role ~= "tool" then
        table.insert(lines, "")
      end
      table.insert(lines, "> " .. tostring(msg.text or ""))
    else
      if idx > 1 then
        table.insert(lines, "")
      end
      local heading = msg.role == "user" and "## You" or (msg.role == "error" and "## Error" or "## Pair")
      table.insert(lines, heading)
      table.insert(lines, "")
      for _, line in ipairs(split_lines(msg.text)) do
        table.insert(lines, line)
      end
    end
    prev_role = msg.role
  end

  if transcript and transcript.running then
    if #lines > 0 then
      table.insert(lines, "")
    end
    if not is_nil(transcript.partial) and transcript.partial ~= "" then
      table.insert(lines, "## Pair")
      table.insert(lines, "")
      for _, line in ipairs(split_lines(transcript.partial)) do
        table.insert(lines, line)
      end
      table.insert(lines, "")
      table.insert(lines, "_Thinking..._")
    else
      table.insert(lines, "_Thinking..._")
    end
  elseif #lines == 0 then
    table.insert(lines, "_No messages in this session yet._")
  end

  return lines
end

local function ensure_buf()
  if state.buf and vim.api.nvim_buf_is_valid(state.buf) then
    return state.buf
  end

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

  state.win = win
  return win
end

local function render(transcript)
  local buf = ensure_buf()
  local lines = format_chat(transcript)

  vim.bo[buf].modifiable = true
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].modifiable = false

  if state.win and vim.api.nvim_win_is_valid(state.win) then
    local session_label = transcript and ("#" .. tostring(transcript.conversationId)) or ""
    local model_label = transcript and (tostring(transcript.provider) .. "/" .. tostring(transcript.modelId)) or ""
    local running_label = (transcript and transcript.running) and " [thinking...]" or ""
    vim.wo[state.win].winbar = string.format(" Pair Transcript %s (%s)%s", session_label, model_label, running_label)

    local last_line = math.max(#lines, 1)
    pcall(vim.api.nvim_win_set_cursor, state.win, { last_line, 0 })
  end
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
