local M = {}

local current_ui = nil

local function centered_geometry()
  local width = math.min(math.max(math.floor(vim.o.columns * 0.5), 48), 80)
  width = math.min(width, math.max(vim.o.columns - 4, 20))
  local height = 1
  local row = math.max(math.floor((vim.o.lines - vim.o.cmdheight - height) / 2) - 1, 1)
  local col = math.max(math.floor((vim.o.columns - width) / 2), 0)
  return {
    width = width,
    height = height,
    row = row,
    col = col,
  }
end

local function hl_exists(name)
  return vim.fn.hlexists(name) == 1
end

local function mini_input(opts, on_confirm)
  local geom = centered_geometry()
  local title = " " .. (opts.prompt or "Pair"):gsub(":%s*$", "") .. " "

  local buf = vim.api.nvim_create_buf(false, true)
  vim.bo[buf].bufhidden = "wipe"
  vim.bo[buf].buftype = "nofile"
  vim.bo[buf].swapfile = false
  vim.bo[buf].filetype = "pair_input"

  if opts.default and opts.default ~= "" then
    vim.api.nvim_buf_set_lines(buf, 0, -1, false, { opts.default })
  end

  local normal_hl = hl_exists("MiniPickNormal") and "MiniPickNormal" or "NormalFloat"
  local border_hl = hl_exists("MiniPickBorder") and "MiniPickBorder" or "FloatBorder"
  local title_hl = hl_exists("MiniPickPrompt") and "MiniPickPrompt" or "FloatTitle"

  local prev_win = vim.api.nvim_get_current_win()
  local win = vim.api.nvim_open_win(buf, true, {
    relative = "editor",
    width = geom.width,
    height = geom.height,
    row = geom.row,
    col = geom.col,
    style = "minimal",
    border = "rounded",
    title = title,
    title_pos = "center",
  })

  vim.wo[win].winhighlight = string.format(
    "NormalFloat:%s,FloatBorder:%s,FloatTitle:%s",
    normal_hl,
    border_hl,
    title_hl
  )
  vim.wo[win].cursorline = false

  local done = false
  local function close_and_finish(value)
    if done then
      return
    end
    done = true
    vim.cmd("stopinsert")
    if vim.api.nvim_win_is_valid(win) then
      vim.api.nvim_win_close(win, true)
    end
    if vim.api.nvim_win_is_valid(prev_win) then
      pcall(vim.api.nvim_set_current_win, prev_win)
    end
    vim.schedule(function()
      on_confirm(value)
    end)
  end

  local function confirm()
    local lines = vim.api.nvim_buf_get_lines(buf, 0, -1, false)
    close_and_finish(table.concat(lines, "\n"))
  end

  local function cancel()
    close_and_finish(nil)
  end

  vim.keymap.set({ "i", "n" }, "<CR>", confirm, { buffer = buf, silent = true })
  vim.keymap.set("n", "<Esc>", cancel, { buffer = buf, silent = true })
  vim.keymap.set("n", "q", cancel, { buffer = buf, silent = true })
  vim.keymap.set("i", "<C-c>", cancel, { buffer = buf, silent = true })

  vim.api.nvim_create_autocmd("BufLeave", {
    buffer = buf,
    once = true,
    callback = cancel,
  })

  vim.cmd("startinsert!")
  return win
end

local function snacks_input(opts, on_confirm)
  local ok, input = pcall(require, "snacks.input")
  if not ok then
    error("pair.nvim: ui = 'snacks' requires snacks.nvim to be installed")
  end

  local geom = centered_geometry()
  return input({
    prompt = opts.prompt or "Pair",
    default = opts.default,
    win = {
      relative = "editor",
      position = "float",
      border = "rounded",
      title_pos = "center",
      width = geom.width,
      height = geom.height,
      row = geom.row,
      col = geom.col,
    },
  }, on_confirm)
end

function M.configure(ui)
  if ui ~= nil and ui ~= "snacks" and ui ~= "mini" then
    error("pair.nvim: invalid ui option '" .. tostring(ui) .. "' (expected 'snacks', 'mini', or nil)")
  end
  current_ui = ui
end

function M.get()
  return current_ui
end

function M.has_input()
  return current_ui == "snacks" or current_ui == "mini"
end

function M.input(opts, on_confirm)
  if current_ui == "snacks" then
    return snacks_input(opts or {}, on_confirm)
  end
  if current_ui == "mini" then
    return mini_input(opts or {}, on_confirm)
  end
  error("pair.nvim: input box requested without ui configured (set ui = 'snacks' or ui = 'mini')")
end

function M.select(items, opts, on_choice)
  opts = opts or {}

  if current_ui == "snacks" then
    local ok_picker, picker = pcall(require, "snacks.picker.select")
    if ok_picker and picker.select then
      return picker.select(items, opts, on_choice)
    end
  elseif current_ui == "mini" then
    local ok_pick, mini_pick = pcall(require, "mini.pick")
    if ok_pick and mini_pick.start then
      local format_item = opts.format_item or tostring
      local entries = {}
      for idx, item in ipairs(items) do
        entries[idx] = {
          text = format_item(item),
          item = item,
          idx = idx,
        }
      end
      local chosen = false
      mini_pick.start({
        source = {
          name = (opts.prompt or "Select"):gsub(":%s*$", ""),
          items = entries,
          choose = function(entry)
            chosen = true
            vim.schedule(function()
              on_choice(entry and entry.item or nil, entry and entry.idx or nil)
            end)
          end,
        },
      })
      if not chosen then
        -- mini.pick handles cancellation by returning nil without calling choose.
        return
      end
      return
    end
  end

  return vim.ui.select(items, opts, on_choice)
end

function M.notify(msg, level, opts)
  level = level or vim.log.levels.INFO
  opts = opts or { title = "pair.nvim" }

  if current_ui == "snacks" then
    local ok_notifier, notifier = pcall(require, "snacks.notifier")
    if ok_notifier and notifier.notify then
      return notifier.notify(msg, level, opts)
    end
  elseif current_ui == "mini" then
    local ok_notify, mini_notify = pcall(require, "mini.notify")
    if ok_notify and mini_notify.make_notify then
      return mini_notify.make_notify()(msg, level, opts)
    end
  end

  return vim.notify(msg, level, opts)
end

return M
