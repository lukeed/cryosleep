CREATE TABLE users (
	id INTEGER PRIMARY KEY,
	login TEXT NOT NULL,
	plan TEXT NOT NULL DEFAULT 'free',
	created INTEGER NOT NULL
);

CREATE TABLE refresh_tokens (
	hash TEXT PRIMARY KEY,
	user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
	family TEXT NOT NULL,
	started INTEGER NOT NULL,
	expires INTEGER NOT NULL,
	used INTEGER
);

CREATE INDEX refresh_family ON refresh_tokens (family);
CREATE INDEX refresh_user ON refresh_tokens (user_id, started);

CREATE TABLE pods (
	id TEXT PRIMARY KEY,
	owner TEXT NOT NULL,
	plan TEXT NOT NULL,
	status TEXT NOT NULL CHECK (status IN ('uploading', 'ready')),
	size INTEGER NOT NULL,
	part_size INTEGER NOT NULL,
	upload_id TEXT NOT NULL,
	public TEXT NOT NULL,
	repo TEXT,
	pr INTEGER,
	created INTEGER NOT NULL,
	expires INTEGER NOT NULL
);

CREATE INDEX pods_owner ON pods (owner, created);
CREATE INDEX pods_expires ON pods (expires);
CREATE INDEX pods_stale ON pods (created) WHERE status = 'uploading';
CREATE INDEX pods_pr ON pods (repo, pr);

CREATE TABLE usage (
	key TEXT NOT NULL,
	day TEXT NOT NULL,
	count INTEGER NOT NULL,
	bytes INTEGER NOT NULL,
	PRIMARY KEY (key, day)
);
