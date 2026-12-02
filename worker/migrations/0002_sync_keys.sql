-- 不想到 Cloudflare 設祕密變數時：第一台裝置按一下就把同步金鑰（只存雜湊）登記在這裡，之後只有這把金鑰能同步
CREATE TABLE IF NOT EXISTS sync_keys (
  name    TEXT PRIMARY KEY,
  hash    TEXT NOT NULL,
  created INTEGER NOT NULL
);
