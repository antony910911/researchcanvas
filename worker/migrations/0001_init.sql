-- 跨裝置同步：每筆本機資料一列，以最後修改時間（mt）決定新舊；刪除以墓碑（del=1）表示
CREATE TABLE IF NOT EXISTS records (
  seq  INTEGER PRIMARY KEY AUTOINCREMENT, -- 伺服器變更序號，下載時當游標
  user TEXT NOT NULL,
  tbl  TEXT NOT NULL,
  id   TEXT NOT NULL,
  mt   INTEGER NOT NULL,
  del  INTEGER NOT NULL DEFAULT 0,
  data TEXT,
  UNIQUE (user, tbl, id)
);
CREATE INDEX IF NOT EXISTS idx_records_user_seq ON records (user, seq);
