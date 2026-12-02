if vim.g.loaded_pair_nvim then
  return
end
vim.g.loaded_pair_nvim = true

vim.api.nvim_create_user_command("Pair", function(cmd)
  local prompt = cmd.args ~= "" and cmd.args or nil
  require("pair").pair(prompt, { force_new = cmd.bang })
end, {
  nargs = "*",
  bang = true,
  desc = "Open centered Pair input (when ui is set) or run :Pair <prompt> in a try worktree (:Pair! for new session)",
})

vim.api.nvim_create_user_command("PairPrototype", function(cmd)
  local prompt = cmd.args ~= "" and cmd.args or nil
  require("pair").prototype(prompt, { force_new = cmd.bang })
end, {
  nargs = "*",
  bang = true,
  desc = "Start a Pair Prototype worktree where each write/edit is committed to a quickfix list (:PairPrototype [prompt], :PairPrototype! for new)",
})

vim.api.nvim_create_user_command("PairSteps", function()
  require("pair").prototype_steps()
end, { desc = "Restore and open the Pair Prototype commits quickfix list" })

vim.api.nvim_create_user_command("PairDiff", function(cmd)
  local idx = cmd.args ~= "" and tonumber(cmd.args) or nil
  require("pair").prototype_diff(idx)
end, { nargs = "?", desc = "Open side-by-side diff split for the selected Pair Prototype commit" })

vim.api.nvim_create_user_command("PairContinue", function()
  local pair = require("pair")
  local session = pair.continue_session()
  if not session then
    require("pair.ui").notify(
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

vim.api.nvim_create_user_command("PairTranscript", function()
  require("pair").open_transcript()
end, { desc = "Open a lower horizontal buffer showing the active Pair session transcript" })

vim.api.nvim_create_user_command("PiTranscript", function()
  require("pair").open_transcript()
end, { desc = "Open a lower horizontal buffer showing the active Pair session transcript" })

vim.api.nvim_create_user_command("PairPing", function()
  local res = require("pair").ping()
  require("pair.ui").notify(vim.inspect(res), vim.log.levels.INFO, { title = "pair.nvim" })
end, { desc = "Ping the pair.nvim TypeScript backend" })

vim.api.nvim_create_user_command("PairStatus", function()
  local res = require("pair").status()
  require("pair.ui").notify(vim.inspect(res), vim.log.levels.INFO, { title = "pair.nvim" })
end, { desc = "Inspect the pair.nvim Pi Durable harness status" })

vim.api.nvim_create_user_command("PairAsk", function(cmd)
  require("pair").ask(cmd.args)
end, { nargs = "+", desc = "Send a prompt to the active Pair session" })

vim.api.nvim_create_user_command("PairAbort", function()
  require("pair").abort()
end, { desc = "Abort the active Pair session run" })

vim.api.nvim_create_user_command("PairStop", function()
  require("pair").stop()
  require("pair.ui").notify("pair.nvim backend stopped", vim.log.levels.INFO, { title = "pair.nvim" })
end, { desc = "Stop the pair.nvim Node RPC backend" })
