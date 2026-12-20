-- Traffic by content (#141): which routers count it (an administrator turns it on, since it loads
-- the content catalog into the router's dataplane), and the bytes each content took, by router and
-- by 5-minute bucket. The nil UUID is "other": the traffic in no content. No subscriber data.
ALTER TABLE routers ADD COLUMN content_counting BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE content_traffic (
    router_id  UUID NOT NULL REFERENCES routers (id) ON DELETE CASCADE,
    content_id UUID NOT NULL,
    bucket     TIMESTAMPTZ NOT NULL,
    -- Layer 3 bytes: in is a packet whose source is in the content (download), out its destination.
    bytes_in   BIGINT NOT NULL DEFAULT 0,
    bytes_out  BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (router_id, content_id, bucket)
);
CREATE INDEX content_traffic_bucket ON content_traffic (bucket);
