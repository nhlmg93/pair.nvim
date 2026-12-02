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
  desc = "Establish a Pair session in a try worktree and optionally send a prompt immediately (:Pair [prompt], :Pair! for new)",
})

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
