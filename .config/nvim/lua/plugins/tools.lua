return {
  {
    "local/gotools",
    dir = vim.fn.stdpath("config") .. "/lua/plugins/gotools",
    ft = "go",
    config = function()
      require("plugins.gotools.gotags").setup()
      require("plugins.gotools.gomod").setup()
      require("plugins.gotools.gobuild").setup()
    end,
  },
  {
    "local/commandline",
    dir = vim.fn.stdpath("config") .. "/lua/plugins/commandline",
    config = function()
      require("plugins.commandline.git_commit").setup()
      require("plugins.commandline.git_diff").setup()
      require("plugins.commandline.format").setup()
      require("plugins.commandline.yaml_format").setup()
    end,
  },
  {
    "will133/vim-dirdiff",
  },
  {
    "gitsang/vim-case-converter",
  },
  {
    "RaafatTurki/hex.nvim",
    opts = {
      is_file_binary_pre_read = function()
        if vim.bo.ft ~= "" then
          return false
        end
        if vim.bo.bin then
          return true
        end
        local f = vim.fn.expand("%:p")
        local st = vim.uv.fs_stat(f)
        if not st or st.type ~= "file" then
          return false
        end
        if
          vim.tbl_contains(
            { "out", "bin", "png", "jpg", "jpeg", "exe", "dll", "so", "o", "a", "zip", "gz", "xz", "zst" },
            vim.fn.expand("%:e")
          )
        then
          return true
        end
        local fd = io.open(f, "rb")
        if not fd then
          return false
        end
        local head = fd:read(512) or ""
        fd:close()
        return head:find("%z") ~= nil
      end,
    },
  },
}
