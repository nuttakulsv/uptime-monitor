CREATE TABLE monitors (
    id text PRIMARY KEY,
    name text NOT NULL,
    url text NOT NULL,
    client text NOT NULL,
    interval_sec integer NOT NULL CHECK (interval_sec BETWEEN 10 AND 86400),
    timeout_ms integer NOT NULL CHECK (timeout_ms BETWEEN 1000 AND 30000),
    failure_threshold integer NOT NULL CHECK (failure_threshold BETWEEN 1 AND 5),
    paused boolean NOT NULL,
    created_at timestamptz NOT NULL,
    status text NOT NULL CHECK (status IN ('unknown', 'up', 'down')),
    consecutive_failures integer NOT NULL CHECK (consecutive_failures >= 0),
    last_checked_at timestamptz,
    next_check_at timestamptz,
    last_latency_ms integer,
    last_status_code integer,
    last_error text,
    ssl_expires_at timestamptz,
    revision text NOT NULL,
    check_lease_token text,
    check_lease_until timestamptz
);
CREATE INDEX monitors_due_idx ON monitors (COALESCE(next_check_at, created_at), id) WHERE NOT paused;

CREATE TABLE checks (
    id text PRIMARY KEY,
    monitor_id text NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    checked_at timestamptz NOT NULL,
    ok boolean NOT NULL,
    status_code integer,
    latency_ms integer,
    error text,
    ssl_expires_at timestamptz
);
CREATE INDEX checks_monitor_time_idx ON checks (monitor_id, checked_at DESC, id DESC);
CREATE INDEX checks_time_idx ON checks (checked_at);

-- Incidents and notifications retain their monitor snapshots even after deletion.
CREATE TABLE incidents (
    id text PRIMARY KEY,
    monitor_id text NOT NULL,
    monitor_name text NOT NULL,
    started_at timestamptz NOT NULL,
    resolved_at timestamptz,
    reason text NOT NULL
);
CREATE UNIQUE INDEX incidents_open_monitor_idx ON incidents (monitor_id) WHERE resolved_at IS NULL;
CREATE INDEX incidents_resolved_idx ON incidents (resolved_at);

CREATE TABLE notifications (
    id text PRIMARY KEY,
    monitor_id text NOT NULL,
    monitor_name text NOT NULL,
    type text NOT NULL CHECK (type IN ('down', 'recovered')),
    created_at timestamptz NOT NULL,
    message text NOT NULL
);
CREATE INDEX notifications_time_idx ON notifications (created_at);

CREATE TABLE notification_outbox (
    notification_id text PRIMARY KEY REFERENCES notifications(id) ON DELETE CASCADE,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 3),
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    lease_token text,
    lease_until timestamptz
);
CREATE INDEX notification_outbox_due_idx ON notification_outbox (next_attempt_at);

CREATE TABLE json_imports (
    digest text PRIMARY KEY,
    imported_at timestamptz NOT NULL DEFAULT now()
);
