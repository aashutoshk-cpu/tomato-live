BEGIN;
CREATE TABLE IF NOT EXISTS fleet_sessions(
 service uuid PRIMARY KEY, scope text NOT NULL, session uuid UNIQUE NOT NULL,
 epoch bigserial UNIQUE NOT NULL, expires timestamptz NOT NULL, revoked boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS actors(
 id uuid primary key default gen_random_uuid(), role text not null,
 lat float8, lng float8, capacity int check(capacity>0));
CREATE TABLE IF NOT EXISTS orders(
 id uuid primary key default gen_random_uuid(),
 customer_id uuid references actors not null, restaurant_id uuid references actors not null,
 request jsonb not null, idem text not null, unique(customer_id,idem),
 total int not null check(total>0), status text not null default 'PLACED'
 check(status in ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
 payment_id text unique, refund_requested boolean not null default false,
 changed timestamptz not null default now(), due timestamptz);
CREATE INDEX IF NOT EXISTS queue ON orders(due) WHERE due IS NOT NULL;
CREATE INDEX IF NOT EXISTS ready_restaurant ON orders(restaurant_id) WHERE status='READY' AND due IS NOT NULL;
CREATE TABLE IF NOT EXISTS offers(
 id uuid primary key default gen_random_uuid(), order_id uuid references orders not null,
 rider_id uuid references actors not null, slot int not null check(slot>0),
 created timestamptz default clock_timestamp(), expires timestamptz default clock_timestamp()+interval '30 seconds',
 state text not null default 'pending' check(state in ('pending','assigned','expired','released')));
CREATE UNIQUE INDEX IF NOT EXISTS one_rider ON offers(order_id) WHERE state in ('pending','assigned');
CREATE UNIQUE INDEX IF NOT EXISTS one_slot ON offers(rider_id,slot) WHERE state in ('pending','assigned');
CREATE INDEX IF NOT EXISTS attempts ON offers(order_id,created desc);
CREATE OR REPLACE VIEW summary AS
 SELECT o.*,a.lat,a.lng,f.rider_id,f.state FROM orders o JOIN actors a ON a.id=o.restaurant_id
 LEFT JOIN offers f ON f.order_id=o.id AND f.state in ('pending','assigned');
COMMIT;

-- Deliver only IDs, after commit. Observers reload the authorized order view.
BEGIN;
CREATE OR REPLACE FUNCTION tomato_order_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_TABLE_NAME = 'offers' THEN
    PERFORM pg_notify('tomato_order', NEW.order_id::text);
  ELSE
    PERFORM pg_notify('tomato_order', NEW.id::text);
  END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE TRIGGER order_change AFTER UPDATE OF status,payment_id,refund_requested ON orders
FOR EACH ROW EXECUTE FUNCTION tomato_order_event();
CREATE OR REPLACE TRIGGER offer_change AFTER INSERT OR UPDATE OF state ON offers
FOR EACH ROW EXECUTE FUNCTION tomato_order_event();
CREATE INDEX IF NOT EXISTS active_dispatch ON orders(status,changed)
 WHERE status IN ('READY','PICKED_UP');
COMMIT;
