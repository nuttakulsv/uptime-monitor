CREATE TABLE clients (
    id text PRIMARY KEY,
    name text NOT NULL UNIQUE,
    sla_target numeric NOT NULL DEFAULT 99.9 CHECK (sla_target BETWEEN 0 AND 100),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
    id text PRIMARY KEY,
    email text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL CHECK (role IN ('admin', 'operator', 'viewer')),
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_idx ON users (lower(email));
CREATE TABLE user_clients (
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    client_id text NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
    PRIMARY KEY (user_id, client_id)
);
CREATE TABLE sessions (
    token_hash text PRIMARY KEY,
    user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_expires_idx ON sessions (expires_at);
CREATE INDEX sessions_user_idx ON sessions (user_id);
CREATE TABLE login_attempts (
    key text PRIMARY KEY,
    failures integer NOT NULL CHECK (failures >= 0),
    window_started_at timestamptz NOT NULL,
    blocked_until timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO clients (id, name)
SELECT 'legacy-' || md5(client), client FROM monitors WHERE client !~ '^[[:space:]]*$' GROUP BY client;
DO $$
DECLARE
    default_name text := 'Unassigned';
    suffix integer := 1;
BEGIN
    WHILE EXISTS (SELECT 1 FROM clients WHERE name=default_name) LOOP
        suffix := suffix + 1;
        default_name := 'Unassigned (' || suffix || ')';
    END LOOP;
    INSERT INTO clients (id,name) VALUES ('unassigned',default_name);
END $$;

ALTER TABLE monitors ADD COLUMN client_id text REFERENCES clients(id);
UPDATE monitors SET client_id=CASE WHEN client ~ '^[[:space:]]*$' THEN 'unassigned' ELSE 'legacy-' || md5(client) END;
ALTER TABLE monitors ALTER COLUMN client_id SET NOT NULL;
CREATE INDEX monitors_client_idx ON monitors (client_id);
ALTER TABLE incidents ADD COLUMN client_id text REFERENCES clients(id);
ALTER TABLE notifications ADD COLUMN client_id text REFERENCES clients(id);
UPDATE incidents i SET client_id=m.client_id FROM monitors m WHERE i.monitor_id=m.id;
UPDATE notifications n SET client_id=m.client_id FROM monitors m WHERE n.monitor_id=m.id;
CREATE INDEX incidents_client_idx ON incidents (client_id);
CREATE INDEX notifications_client_idx ON notifications (client_id);

CREATE FUNCTION preserve_monitor_client() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.client_id IS DISTINCT FROM OLD.client_id THEN
        RAISE EXCEPTION 'Monitor client ownership cannot change' USING ERRCODE='23514';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER monitors_immutable_client BEFORE UPDATE OF client_id ON monitors
FOR EACH ROW EXECUTE FUNCTION preserve_monitor_client();
