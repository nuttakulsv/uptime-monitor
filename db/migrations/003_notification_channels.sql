CREATE TABLE notification_channels (
    id text PRIMARY KEY,
    client_id text NOT NULL REFERENCES clients(id),
    name text NOT NULL,
    provider text NOT NULL CHECK (provider IN ('webhook','slack','discord','line')),
    enabled boolean NOT NULL DEFAULT true,
    on_down boolean NOT NULL DEFAULT true,
    on_recovered boolean NOT NULL DEFAULT true,
    revision text NOT NULL,
    encrypted_config text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    deleted_at timestamptz,
    CHECK ((deleted_at IS NULL AND encrypted_config IS NOT NULL) OR
           (deleted_at IS NOT NULL AND encrypted_config IS NULL AND NOT enabled))
);
CREATE UNIQUE INDEX notification_channels_active_name_idx
    ON notification_channels (client_id, name) WHERE deleted_at IS NULL;
CREATE INDEX notification_channels_client_idx ON notification_channels (client_id);

CREATE FUNCTION preserve_notification_channel_owner() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id OR NEW.provider IS DISTINCT FROM OLD.provider THEN
        RAISE EXCEPTION 'Channel client and provider cannot change' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER notification_channels_immutable_owner
    BEFORE UPDATE OF client_id, provider ON notification_channels
    FOR EACH ROW EXECUTE FUNCTION preserve_notification_channel_owner();

CREATE TABLE channel_deliveries (
    id text PRIMARY KEY,
    channel_id text NOT NULL REFERENCES notification_channels(id),
    client_id text NOT NULL REFERENCES clients(id),
    client_name text NOT NULL,
    channel_name text NOT NULL,
    provider text NOT NULL CHECK (provider IN ('webhook','slack','discord','line')),
    revision text NOT NULL,
    notification_id text REFERENCES notifications(id) ON DELETE SET NULL,
    event_type text NOT NULL CHECK (event_type IN ('down','recovered','test')),
    payload jsonb NOT NULL,
    status text NOT NULL CHECK (status IN ('queued','sending','retry','accepted','failed','cancelled')),
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    next_attempt_at timestamptz,
    lease_token text,
    lease_until timestamptz,
    last_attempt_at timestamptz,
    finished_at timestamptz,
    http_status integer CHECK (http_status BETWEEN 100 AND 599),
    error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE(notification_id, channel_id)
);
CREATE INDEX channel_deliveries_due_idx ON channel_deliveries (next_attempt_at, id)
    WHERE status IN ('queued','retry','sending');
CREATE INDEX channel_deliveries_client_time_idx ON channel_deliveries (client_id,created_at DESC);
CREATE INDEX channel_deliveries_channel_time_idx ON channel_deliveries (channel_id,created_at DESC);
CREATE INDEX channel_deliveries_time_idx ON channel_deliveries (created_at);
