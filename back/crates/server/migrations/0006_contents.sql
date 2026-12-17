-- Whose content an address is (#130): a catalog of contents (Google, Netflix, Meta, ...) and the
-- prefixes prisma-web learned for each, with where each came from. No subscriber data.
CREATE TABLE contents (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    -- The shipped content's key ("google", "netflix"); NULL for one an administrator added.
    key        TEXT UNIQUE,
    name       TEXT NOT NULL,
    color      TEXT NOT NULL,
    -- A CDN serving many sites (Akamai, Cloudflare): its tag does not say which site.
    shared     BOOLEAN NOT NULL DEFAULT FALSE,
    asns       BIGINT[] NOT NULL DEFAULT '{}',
    -- Domain suffixes, for learning from the ISP's DNS (phase 2).
    domains    TEXT[] NOT NULL DEFAULT '{}',
    enabled    BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE content_prefixes (
    content_id UUID NOT NULL REFERENCES contents (id) ON DELETE CASCADE,
    prefix     CIDR NOT NULL,
    -- manual: the operator's; dns: seen in the ISP's DNS; list: the provider's published ranges;
    -- asn: announced by one of the content's autonomous systems.
    source     TEXT NOT NULL CHECK (source IN ('manual', 'dns', 'list', 'asn')),
    seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (content_id, prefix, source)
);
CREATE INDEX content_prefixes_prefix ON content_prefixes USING gist (prefix inet_ops);

-- How each content's last refresh went, per source.
CREATE TABLE content_refresh (
    content_id UUID NOT NULL REFERENCES contents (id) ON DELETE CASCADE,
    source     TEXT NOT NULL,
    at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    ok         BOOLEAN NOT NULL,
    prefixes   INTEGER NOT NULL DEFAULT 0,
    error      TEXT,
    PRIMARY KEY (content_id, source)
);
