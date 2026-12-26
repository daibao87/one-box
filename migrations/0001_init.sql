-- 時間一律存成毫秒整數，金額一律存成整數元。

CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL,
  salt TEXT NOT NULL,
  hash TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  suspended INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 只存 token 的雜湊，資料庫外洩時也無法直接拿來登入
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE login_failures (
  who TEXT NOT NULL,
  at INTEGER NOT NULL
);
CREATE INDEX login_failures_who ON login_failures(who, at);

CREATE TABLE groups (
  id INTEGER PRIMARY KEY,
  host_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  store TEXT NOT NULL,
  store_url TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL,
  area TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  ship_fee INTEGER NOT NULL CHECK (ship_fee >= 0),
  free_over INTEGER CHECK (free_over > 0),
  actual_fee INTEGER CHECK (actual_fee >= 0),
  split TEXT NOT NULL CHECK (split IN ('amount', 'equal')),
  max_members INTEGER NOT NULL,
  deadline INTEGER NOT NULL,
  pickup_place TEXT NOT NULL,
  pay_info TEXT NOT NULL DEFAULT '',
  eta TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open'
    CHECK (status IN ('open', 'checking', 'paying', 'ordered', 'arrived', 'done', 'cancelled')),
  cancel_reason TEXT NOT NULL DEFAULT '',
  saved INTEGER NOT NULL DEFAULT 0,
  hidden INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX groups_open ON groups(status, deadline);
CREATE INDEX groups_host ON groups(host_id);

CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  note TEXT NOT NULL DEFAULT '',
  ship_share INTEGER,
  due INTEGER,
  payment TEXT NOT NULL DEFAULT 'unpaid'
    CHECK (payment IN ('unpaid', 'claimed', 'confirmed', 'refunded')),
  pickup_code TEXT NOT NULL,
  picked_at INTEGER,
  created_at INTEGER NOT NULL,
  UNIQUE (group_id, user_id)
);
CREATE INDEX orders_user ON orders(user_id);

CREATE TABLE items (
  id INTEGER PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT NOT NULL DEFAULT '',
  price INTEGER NOT NULL CHECK (price > 0),
  qty INTEGER NOT NULL CHECK (qty > 0),
  missing INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX items_order ON items(order_id);

CREATE TABLE comments (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX comments_group ON comments(group_id);

CREATE TABLE reviews (
  group_id INTEGER NOT NULL REFERENCES groups(id),
  from_id INTEGER NOT NULL REFERENCES users(id),
  to_id INTEGER NOT NULL REFERENCES users(id),
  stars INTEGER NOT NULL CHECK (stars BETWEEN 1 AND 5),
  body TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  PRIMARY KEY (group_id, from_id, to_id)
);
CREATE INDEX reviews_to ON reviews(to_id);

CREATE TABLE wishes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  title TEXT NOT NULL,
  store TEXT NOT NULL,
  store_url TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  group_id INTEGER REFERENCES groups(id),
  created_at INTEGER NOT NULL
);

CREATE TABLE wish_votes (
  wish_id INTEGER NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id),
  PRIMARY KEY (wish_id, user_id)
);

CREATE TABLE notifications (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  body TEXT NOT NULL,
  link TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX notifications_user ON notifications(user_id, id);

CREATE TABLE reports (
  id INTEGER PRIMARY KEY,
  group_id INTEGER NOT NULL REFERENCES groups(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  reason TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT '' CHECK (result IN ('', 'hidden', 'dismissed')),
  created_at INTEGER NOT NULL,
  UNIQUE (group_id, user_id)
);
