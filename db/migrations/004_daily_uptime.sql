ALTER TABLE monitors ADD COLUMN url_changed_at timestamptz;

-- Raw checks are deleted after 7 days. One row per monitor and UTC day is small enough to keep.
CREATE TABLE daily_uptime (
    monitor_id text NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
    day date NOT NULL,
    samples integer NOT NULL,
    successes integer NOT NULL CHECK (successes BETWEEN 0 AND samples),
    PRIMARY KEY (monitor_id, day)
);
INSERT INTO daily_uptime (monitor_id, day, samples, successes)
SELECT monitor_id, (checked_at AT TIME ZONE 'UTC')::date, count(*), count(*) FILTER (WHERE ok)
FROM checks GROUP BY 1, 2;
