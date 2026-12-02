local rpc = require("pair.rpc")
local ui = require("pair.ui")

local M = {}

local QF_TITLE = "Pair Prototype"

local state = {
  diff_tab = nil,
  left_win = nil,
  right_win = nil,
  left_buf = nil,
  right_buf = nil,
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
end

local function bind_diff_keymaps(buf)
  vim.keymap.set("n", "q", function()
    M.close_diff()
  end, { buffer = buf, silent = true, desc = "Close Pair Prototype diff view" })

  vim.keymap.set("n", "]p", function()
    M.step_delta(1)
  end, { buffer = buf, silent = true, desc = "Next Pair Prototype commit" })

  vim.keymap.set("n", "[p", function()
    M.step_delta(-1)
  end, { buffer = buf, silent = true, desc = "Previous Pair Prototype commit" })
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

local function ensure_diff_layout()
  ensure_diff_buffers()

  local valid_tab = state.diff_tab and vim.api.nvim_tabpage_is_valid(state.diff_tab)
  local valid_left = state.left_win and vim.api.nvim_win_is_valid(state.left_win)
  local valid_right = state.right_win and vim.api.nvim_win_is_valid(state.right_win)

  if valid_tab and valid_left and valid_right then
    vim.api.nvim_set_current_tabpage(state.diff_tab)
    return
  end

  vim.cmd("tabnew")
  state.diff_tab = vim.api.nvim_get_current_tabpage()
  state.left_win = vim.api.nvim_get_current_win()
  vim.api.nvim_win_set_buf(state.left_win, state.left_buf)

  vim.cmd("rightbelow vsplit")
  state.right_win = vim.api.nvim_get_current_win()
  vim.api.nvim_win_set_buf(state.right_win, state.right_buf)

  vim.api.nvim_set_current_win(state.left_win)
  vim.cmd("diffthis")
  vim.api.nvim_set_current_win(state.right_win)
  vim.cmd("diffthis")

  -- Keep the quickfix list visible right below the side-by-side diff.
  vim.cmd("botright copen 8")
  vim.api.nvim_set_current_win(state.right_win)
end

local function has_qf_window_in_tab()
  for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
    if vim.fn.getwininfo(win)[1].quickfix == 1 then
      return true
    end
  end
  return false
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
          vim.fn.setqflist({}, "r", { idx = line })
          M.open_diff(item.user_data)
        end
      end, { buffer = ev.buf, silent = true, desc = "Open Pair Prototype commit diff split" })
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

  local before_name = string.format("pair://before/%s/%s", short_sha(step.baseSha), step.path)
  local after_name = string.format("pair://after/%s/%s", short_sha(step.commitSha), step.path)

  configure_diff_buf(state.left_buf, before_name, ft, before_lines)
  configure_diff_buf(state.right_buf, after_name, ft, after_lines)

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
end

function M.step_delta(delta)
  local qf = vim.fn.getqflist({ title = 1, idx = 1, items = 1 })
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

  vim.fn.setqflist({}, "r", { idx = next_idx })
  local item = qf.items[next_idx]
  if item and item.user_data then
    M.open_diff(item.user_data)
  end
end

function M.open_diff_at(index)
  local qf = vim.fn.getqflist({ title = 1, idx = 1, items = 1 })
  if qf.title ~= QF_TITLE then
    M.open_steps(false)
    qf = vim.fn.getqflist({ title = 1, idx = 1, items = 1 })
  end

  if not qf.items or #qf.items == 0 then
    ui.notify("No Pair Prototype commits yet.", vim.log.levels.INFO, { title = "pair.nvim" })
    return
  end

  local target = index or qf.idx or 1
  target = math.min(math.max(target, 1), #qf.items)
  vim.fn.setqflist({}, "r", { idx = target })
  M.open_diff(qf.items[target].user_data)
end

function M.close_diff()
  if state.diff_tab and vim.api.nvim_tabpage_is_valid(state.diff_tab) then
    if #vim.api.nvim_list_tabpages() > 1 then
      vim.api.nvim_set_current_tabpage(state.diff_tab)
      vim.cmd("tabclose")
    else
      if state.left_win and vim.api.nvim_win_is_valid(state.left_win) then
        pcall(vim.api.nvim_win_close, state.left_win, true)
      end
      if state.right_win and vim.api.nvim_win_is_valid(state.right_win) then
        pcall(vim.api.nvim_win_close, state.right_win, true)
      end
    end
  end
  state.diff_tab = nil
  state.left_win = nil
  state.right_win = nil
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
