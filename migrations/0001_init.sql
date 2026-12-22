-- Flashback site: clip metadata. Videos and thumbnails live in R2.

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE clips (
  id            TEXT PRIMARY KEY,                  -- short public id, used in /c/<id>
  client_key    TEXT UNIQUE,                       -- lets the phone retry/resume without making duplicates
  title         TEXT NOT NULL,
  game          TEXT NOT NULL DEFAULT '',
  tags          TEXT NOT NULL DEFAULT '',          -- comma separated, no spaces around commas
  visibility    TEXT NOT NULL DEFAULT 'unlisted' CHECK (visibility IN ('public', 'unlisted', 'private')),
  status        TEXT NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready')),
  size          INTEGER NOT NULL DEFAULT 0,        -- bytes
  duration_ms   INTEGER NOT NULL DEFAULT 0,
  width         INTEGER NOT NULL DEFAULT 0,
  height        INTEGER NOT NULL DEFAULT 0,
  mime          TEXT NOT NULL DEFAULT 'video/mp4',
  video_key     TEXT NOT NULL,
  thumb_key     TEXT,
  upload_id     TEXT,                              -- R2 multipart upload id while uploading
  created_at    INTEGER NOT NULL,                  -- when the clip was recorded (ms)
  uploaded_at   INTEGER,
  row_created_at INTEGER NOT NULL,                 -- when this row was made (ms)
  views         INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX clips_feed ON clips (status, visibility, created_at DESC);

CREATE TABLE upload_parts (
  clip_id TEXT NOT NULL,
  part    INTEGER NOT NULL,
  etag    TEXT NOT NULL,
  size    INTEGER NOT NULL,
  PRIMARY KEY (clip_id, part)
);

-- Phones that have been paired with this site (token is stored hashed).
CREATE TABLE devices (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL
);

CREATE TABLE pair_codes (
  code       TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);

CREATE TABLE login_attempts (
  ip   TEXT NOT NULL,
  kind TEXT NOT NULL,
  at   INTEGER NOT NULL
);
CREATE INDEX login_attempts_ip ON login_attempts (ip, kind, at);
