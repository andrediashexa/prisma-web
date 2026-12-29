-- The charts' long history (#176): the traffic of each interface and the CGNAT's totals, a row a
-- minute (kept HISTORY_MINUTE_DAYS, 7 by default) and a row an hour (HISTORY_HOUR_DAYS, 400). An
-- hour's row is the average of its minutes, and the highest sample among them. Rates in bit/s.
CREATE TABLE traffic_minute (
    router_id UUID NOT NULL REFERENCES routers (id) ON DELETE CASCADE,
    iface     TEXT NOT NULL,
    at        TIMESTAMPTZ NOT NULL,
    rx_bps    BIGINT NOT NULL,
    tx_bps    BIGINT NOT NULL,
    rx_peak   BIGINT NOT NULL,
    tx_peak   BIGINT NOT NULL,
    PRIMARY KEY (router_id, iface, at)
);
CREATE INDEX traffic_minute_at ON traffic_minute (at);
-- The hours are recomputed from a router's recent minutes, every interface at once.
CREATE INDEX traffic_minute_router_at ON traffic_minute (router_id, at);

CREATE TABLE traffic_hour (LIKE traffic_minute INCLUDING ALL);
ALTER TABLE traffic_hour ADD FOREIGN KEY (router_id) REFERENCES routers (id) ON DELETE CASCADE;

CREATE TABLE cgnat_minute (
    router_id     UUID NOT NULL REFERENCES routers (id) ON DELETE CASCADE,
    at            TIMESTAMPTZ NOT NULL,
    subscribers   BIGINT NOT NULL,
    ports_in_use  BIGINT NOT NULL,
    sessions      BIGINT NOT NULL,
    sessions_peak BIGINT NOT NULL,
    refusals      BIGINT NOT NULL,
    PRIMARY KEY (router_id, at)
);
CREATE INDEX cgnat_minute_at ON cgnat_minute (at);

CREATE TABLE cgnat_hour (LIKE cgnat_minute INCLUDING ALL);
ALTER TABLE cgnat_hour ADD FOREIGN KEY (router_id) REFERENCES routers (id) ON DELETE CASCADE;
