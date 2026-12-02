if vim.g.loaded_pair_nvim then
  return
end
vim.g.loaded_pair_nvim = true

vim.api.nvim_create_user_command("Pair", function(cmd)
  local pair = require("pair")
  local session = pair.start_session({
    name = cmd.args ~= "" and cmd.args or nil,
    force_new = cmd.bang,
  })
  local verb = session.created and "Started" or "Attached to"
  pair._notify_session(verb, session)
end, {
  nargs = "?",
  bang = true,
  desc = "Establish a Pair session in a try worktree (:Pair [name], :Pair! for new)",
})

vim.api.nvim_create_user_command("PairContinue", function()
  local pair = require("pair")
  local session = pair.continue_session()
  if not session then
    vim.notify(
      "No previous Pair session found to continue. Run :Pair to start one.",
      vim.log.levels.WARN,
      { title = "pair.nvim" }
    )
    return
  end
  pair._notify_session("Continued", session)
end, { desc = "Continue the most recent Pair session left off" })

vim.api.nvim_create_user_command("PairResume", function()
  require("pair").pick_session()
end, { desc = "Open a picker to resume a past Pair session" })

vim.api.nvim_create_user_command("PairPing", function()
  local res = require("pair").ping()
  vim.notify(vim.inspect(res), vim.log.levels.INFO, { title = "pair.nvim" })
end, { desc = "Ping the pair.nvim TypeScript backend" })

vim.api.nvim_create_user_command("PairStatus", function()
  local res = require("pair").status()
  vim.notify(vim.inspect(res), vim.log.levels.INFO, { title = "pair.nvim" })
end, { desc = "Inspect the pair.nvim Pi Durable harness status" })

vim.api.nvim_create_user_command("PairAsk", function(cmd)
  require("pair").ask(cmd.args)
end, { nargs = "+", desc = "Send a prompt to the active Pair session" })

vim.api.nvim_create_user_command("PairAbort", function()
  require("pair").abort()
end, { desc = "Abort the active Pair session run" })

vim.api.nvim_create_user_command("PairStop", function()
  require("pair").stop()
  vim.notify("pair.nvim backend stopped", vim.log.levels.INFO)
end, { desc = "Stop the pair.nvim Node RPC backend" })
