-- Single sign-on with Microsoft and Google by OpenID Connect (#161).

-- The email a user's Microsoft or Google account is matched by, when it has no linked account yet.
ALTER TABLE users ADD COLUMN email TEXT;
CREATE UNIQUE INDEX users_email_key ON users (lower(email)) WHERE email IS NOT NULL;

-- One row per provider an administrator configured. The client secret is never sent back.
CREATE TABLE sso_providers (
    provider        TEXT PRIMARY KEY CHECK (provider IN ('microsoft', 'google')),
    enabled         BOOLEAN NOT NULL DEFAULT FALSE,
    client_id       TEXT NOT NULL DEFAULT '',
    client_secret   TEXT NOT NULL DEFAULT '',
    -- Microsoft only: the directory (tenant) ID or one of its domains; never common.
    tenant          TEXT NOT NULL DEFAULT '',
    -- Email domains accepted; empty accepts any (only linked or matching users then).
    allowed_domains TEXT[] NOT NULL DEFAULT '{}',
    -- Creates a user for an account from an allowed domain that matches none.
    auto_create     BOOLEAN NOT NULL DEFAULT FALSE,
    default_role    TEXT NOT NULL DEFAULT 'viewer' CHECK (default_role IN ('admin', 'operator', 'viewer')),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The address prisma-web is reached at, which the redirect URIs are built from.
CREATE TABLE sso_settings (
    id         BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
    public_url TEXT NOT NULL DEFAULT ''
);
INSERT INTO sso_settings DEFAULT VALUES;

-- A Microsoft or Google account linked to a user: the provider's stable subject.
CREATE TABLE user_identities (
    provider     TEXT NOT NULL CHECK (provider IN ('microsoft', 'google')),
    subject      TEXT NOT NULL,
    user_id      UUID NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    email        TEXT,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (provider, subject)
);
CREATE INDEX user_identities_user_id_idx ON user_identities (user_id);

-- A sign-in on its way: the state's hash, used once, for ten minutes.
CREATE TABLE sso_pending (
    state_hash    BYTEA PRIMARY KEY,
    provider      TEXT NOT NULL,
    nonce         TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    next_path     TEXT NOT NULL DEFAULT '/',
    expires_at    TIMESTAMPTZ NOT NULL
);
