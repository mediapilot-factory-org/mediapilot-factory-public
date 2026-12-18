DROP TABLE IF EXISTS outbox_events;

DROP FUNCTION IF EXISTS prevent_published_outbox_event_change();
