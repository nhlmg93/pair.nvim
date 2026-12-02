local rpc = require("pair.rpc")
local ui = require("pair.ui")

local M = {}

local QF_TITLE = "Pair Prototype"

local state = {
  left_win = nil,
  right_win = nil,
  left_buf = nil,
  right_buf = nil,
  prev_buf = nil,
  autocmds_installed = false,
}

local function is_nil(value)
  return value == nil or value == vim.NIL
end

local function short_sha(sha)
  return tostring(sha or ""):sub(1, 7)
end

local function step_to_qf_item(step)
  local filename = step.worktreePath and (step.worktreePath .. "/" .. step.path) or step.path
  return {
    filename = filename,
    lnum = step.lnum or 1,
    col = 1,
    text = string.format("[%s] %s", tostring(step.tool or "edit"), tostring(step.summary or step.path)),
    user_data = step,
  }
end

local function git_show_lines(worktree_path, rev, rel_path)
  local res = vim.system({ "git", "-C", worktree_path, "show", rev .. ":" .. rel_path }, { text = true }):wait()
  if res.code ~= 0 then
    return {}, false
  end
  local out = res.stdout or ""
  if out == "" then
    return {}, true
  end
  local lines = vim.split(out, "\n", { plain = true })
  if lines[#lines] == "" then
    table.remove(lines, #lines)
  end
  return lines, true
end

local function bind_diff_keymaps(buf)
  vim.keymap.set("n", "q", function()
    M.close_diff()
  end, { buffer = buf, silent = true, nowait = true, desc = "Close Pair Prototype diff view" })

  vim.keymap.set("n", "]p", function()
    M.step_delta(1)
  end, { buffer = buf, silent = true, nowait = true, desc = "Next Pair Prototype commit" })

  vim.keymap.set("n", "[p", function()
    M.step_delta(-1)
  end, { buffer = buf, silent = true, nowait = true, desc = "Previous Pair Prototype commit" })
end

local function configure_diff_buf(buf, name, ft, lines)
  pcall(vim.api.nvim_buf_set_name, buf, name)
  vim.bo[buf].buftype = "nofile"
  vim.bo[buf].bufhidden = "hide"
  vim.bo[buf].swapfile = false
  vim.bo[buf].modifiable = true
  vim.api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].modifiable = false
  if ft and ft ~= "" then
    vim.bo[buf].filetype = ft
  end
  bind_diff_keymaps(buf)
end

local function ensure_diff_buffers()
  if not (state.left_buf and vim.api.nvim_buf_is_valid(state.left_buf)) then
    state.left_buf = vim.api.nvim_create_buf(false, true)
    bind_diff_keymaps(state.left_buf)
  end
  if not (state.right_buf and vim.api.nvim_buf_is_valid(state.right_buf)) then
    state.right_buf = vim.api.nvim_create_buf(false, true)
    bind_diff_keymaps(state.right_buf)
  end
end

local function get_qf_window_in_tab()
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local info = vim.fn.getwininfo(win)[1]
    if info and info.quickfix == 1 then
      return win
    end
  end
  return nil
end

local function is_win_in_current_tab(win)
  if not (win and vim.api.nvim_win_is_valid(win)) then
    return false
  end
  return vim.api.nvim_win_get_tabpage(win) == vim.api.nvim_get_current_tabpage()
end

local function find_normal_win_in_tab()
  local cur = vim.api.nvim_get_current_win()
  local cur_info = vim.fn.getwininfo(cur)[1]
  if cur_info and cur_info.quickfix == 0 and vim.api.nvim_win_get_config(cur).relative == "" then
    return cur
  end
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    local info = vim.fn.getwininfo(win)[1]
    if info and info.quickfix == 0 and vim.api.nvim_win_get_config(win).relative == "" then
      return win
    end
  end
  return nil
end

local function ensure_diff_layout()
  ensure_diff_buffers()

  if is_win_in_current_tab(state.left_win) and is_win_in_current_tab(state.right_win) then
    vim.api.nvim_win_set_buf(state.left_win, state.left_buf)
    vim.api.nvim_win_set_buf(state.right_win, state.right_buf)
    return
  end

  local host_win = find_normal_win_in_tab()
  if not host_win then
    vim.cmd("topleft split")
    host_win = vim.api.nvim_get_current_win()
  end

  local current_buf = vim.api.nvim_win_get_buf(host_win)
  if current_buf ~= state.left_buf and current_buf ~= state.right_buf then
    state.prev_buf = current_buf
  end

  state.left_win = host_win
  vim.api.nvim_set_current_win(state.left_win)
  vim.api.nvim_win_set_buf(state.left_win, state.left_buf)

  vim.cmd("rightbelow vsplit")
  state.right_win = vim.api.nvim_get_current_win()
  vim.api.nvim_win_set_buf(state.right_win, state.right_buf)

  vim.api.nvim_set_current_win(state.left_win)
  vim.cmd("diffthis")
  vim.api.nvim_set_current_win(state.right_win)
  vim.cmd("diffthis")
end

local function sync_qf_cursor(idx)
  vim.fn.setqflist({}, "a", { idx = idx })
  local qf_win = get_qf_window_in_tab()
  if qf_win and vim.api.nvim_win_is_valid(qf_win) then
    pcall(vim.api.nvim_win_set_cursor, qf_win, { idx, 0 })
  end
end

local function has_qf_window_in_tab()
  return get_qf_window_in_tab() ~= nil
end

local function bind_qf_keymaps(buf)
  vim.keymap.set("n", "<CR>", function()
    local qf = vim.fn.getqflist({ title = 1, items = 1 })
    if qf.title ~= QF_TITLE then
      local key = vim.api.nvim_replace_termcodes("<CR>", true, false, true)
      vim.api.nvim_feedkeys(key, "n", false)
      return
    end
    local line = vim.fn.line(".")
    local item = qf.items and qf.items[line]
    if item and item.user_data and item.user_data.commitSha then
      sync_qf_cursor(line)
      M.open_diff(item.user_data)
    end
  end, { buffer = buf, silent = true, nowait = true, desc = "Open Pair Prototype commit diff split" })

  vim.keymap.set("n", "]p", function()
    local qf = vim.fn.getqflist({ title = 1 })
    if qf.title ~= QF_TITLE then
      return
    end
    M.step_delta(1)
  end, { buffer = buf, silent = true, nowait = true, desc = "Next Pair Prototype commit" })

  vim.keymap.set("n", "[p", function()
    local qf = vim.fn.getqflist({ title = 1 })
    if qf.title ~= QF_TITLE then
      return
    end
    M.step_delta(-1)
  end, { buffer = buf, silent = true, nowait = true, desc = "Previous Pair Prototype commit" })

  vim.keymap.set("n", "q", function()
    vim.cmd("cclose")
  end, { buffer = buf, silent = true, nowait = true, desc = "Close quickfix window" })
end

local function ensure_qf_keymaps_in_tab()
  local qf_win = get_qf_window_in_tab()
  if qf_win and vim.api.nvim_win_is_valid(qf_win) then
    bind_qf_keymaps(vim.api.nvim_win_get_buf(qf_win))
  end
end

function M.ensure_autocmds()
  if state.autocmds_installed then
    return
  end
  state.autocmds_installed = true

  local group = vim.api.nvim_create_augroup("PairPrototypeQuickfix", { clear = true })

  vim.api.nvim_create_autocmd("FileType", {
    group = group,
    pattern = "qf",
    callback = function(ev)
      bind_qf_keymaps(ev.buf)
    end,
  })
end

function M.open_diff(step)
  if not step or not step.commitSha then
    ui.notify("No Pair Prototype commit selected.", vim.log.levels.WARN, { title = "pair.nvim" })
    return
  end

  M.ensure_autocmds()
  ensure_diff_layout()

  local before_lines, existed = git_show_lines(step.worktreePath, step.baseSha, step.path)
  local after_lines = git_show_lines(step.worktreePath, step.commitSha, step.path)
  local ft = vim.filetype.match({ filename = step.path }) or ""

  configure_diff_buf(state.left_buf, "pair://prototype/before", ft, before_lines)
  configure_diff_buf(state.right_buf, "pair://prototype/after", ft, after_lines)

  local before_label = existed
      and string.format(" Before (%s) · %s", short_sha(step.baseSha), step.path)
    or string.format(" Before (new file) · %s", step.path)
  local after_label = string.format(
    " After (%s) · %s — %s",
    short_sha(step.commitSha),
    step.path,
    tostring(step.summary or "")
  )

  vim.wo[state.left_win].winbar = before_label
  vim.wo[state.right_win].winbar = after_label

  vim.api.nvim_set_current_win(state.left_win)
  vim.cmd("diffthis")
  vim.api.nvim_set_current_win(state.right_win)
  vim.cmd("diffthis")
  vim.cmd("diffupdate")

  local target_line = math.min(math.max(step.lnum or 1, 1), math.max(#after_lines, 1))
  pcall(vim.api.nvim_win_set_cursor, state.right_win, { target_line, 0 })
  pcall(vim.cmd, "normal! zz")
  ensure_qf_keymaps_in_tab()
end

function M.step_delta(delta)
  local qf = vim.fn.getqflist({ title = 1, idx = 0, items = 1 })
  if qf.title ~= QF_TITLE or not qf.items or #qf.items == 0 then
    ui.notify("No Pair Prototype commits in quickfix list. Run :PairSteps.", vim.log.levels.WARN, { title = "pair.nvim" })
    return
  end

  local next_idx = (qf.idx or 1) + delta
  if next_idx < 1 then
    next_idx = 1
  elseif next_idx > #qf.items then
    next_idx = #qf.items
  end

  sync_qf_cursor(next_idx)
  local item = qf.items[next_idx]
  if item and item.user_data then
    M.open_diff(item.user_data)
  end
end

function M.open_diff_at(index)
  local qf = vim.fn.getqflist({ title = 1, idx = 0, items = 1 })
  if qf.title ~= QF_TITLE then
    M.open_steps(false)
    qf = vim.fn.getqflist({ title = 1, idx = 0, items = 1 })
  end

  if not qf.items or #qf.items == 0 then
    ui.notify("No Pair Prototype commits yet.", vim.log.levels.INFO, { title = "pair.nvim" })
    return
  end

  local target = index or qf.idx or 1
  target = math.min(math.max(target, 1), #qf.items)
  sync_qf_cursor(target)
  M.open_diff(qf.items[target].user_data)
end

function M.close_diff()
  if state.right_win and vim.api.nvim_win_is_valid(state.right_win) then
    vim.api.nvim_set_current_win(state.right_win)
    vim.cmd("diffoff")
    pcall(vim.api.nvim_win_close, state.right_win, true)
  end

  if state.left_win and vim.api.nvim_win_is_valid(state.left_win) then
    vim.api.nvim_set_current_win(state.left_win)
    vim.cmd("diffoff")
    vim.wo[state.left_win].winbar = ""
    if state.prev_buf and vim.api.nvim_buf_is_valid(state.prev_buf) then
      vim.api.nvim_win_set_buf(state.left_win, state.prev_buf)
    else
      vim.cmd("enew")
    end
  end

  state.left_win = nil
  state.right_win = nil
  state.prev_buf = nil
end

function M.set_steps(steps, open_qf)
  M.ensure_autocmds()
  local items = {}
  for _, step in ipairs(steps or {}) do
    table.insert(items, step_to_qf_item(step))
  end

  vim.fn.setqflist({}, "r", {
    title = QF_TITLE,
    items = items,
  })

  if open_qf and #items > 0 then
    local prev_win = vim.api.nvim_get_current_win()
    vim.cmd("botright copen 8")
    ensure_qf_keymaps_in_tab()
    if vim.api.nvim_win_is_valid(prev_win) then
      vim.api.nvim_set_current_win(prev_win)
    end
  end

  return items
end

function M.on_step(step)
  if not step or is_nil(step) then
    return
  end
  M.ensure_autocmds()

  local qf = vim.fn.getqflist({ title = 1, items = 1 })
  local item = step_to_qf_item(step)
  local is_empty = not qf.items or #qf.items == 0

  if is_empty then
    vim.fn.setqflist({}, "r", {
      title = QF_TITLE,
      items = { item },
    })
    if not has_qf_window_in_tab() then
      local prev_win = vim.api.nvim_get_current_win()
      vim.cmd("botright copen 8")
      ensure_qf_keymaps_in_tab()
      if vim.api.nvim_win_is_valid(prev_win) then
        vim.api.nvim_set_current_win(prev_win)
      end
    end
  elseif qf.title == QF_TITLE then
    vim.fn.setqflist({}, "a", {
      title = QF_TITLE,
      items = { item },
    })
  end

  ui.notify(
    string.format("Prototype commit #%s [%s]: %s", tostring(step.stepId), tostring(step.tool), tostring(step.summary)),
    vim.log.levels.INFO,
    { title = "pair.nvim" }
  )
end

function M.open_steps(open_qf)
  if open_qf == nil then
    open_qf = true
  end
  local steps = rpc.request("pair/prototype/steps")
  if is_nil(steps) or #steps == 0 then
    ui.notify("No Pair Prototype commits recorded for the active session yet.", vim.log.levels.INFO, { title = "pair.nvim" })
    return {}
  end

  M.set_steps(steps, open_qf)
  if open_qf then
    vim.cmd("botright copen 8")
    ensure_qf_keymaps_in_tab()
  end
  return steps
end

function M.sync_if_prototype(session)
  if not session or not session.prototype then
    return
  end
  local steps = rpc.request("pair/prototype/steps")
  if not is_nil(steps) and #steps > 0 then
    M.set_steps(steps, false)
  end
end

return M
