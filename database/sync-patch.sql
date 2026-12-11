-- ============================================================================
-- AquaTrack: Cross-Role Synchronization & Delivery Backfill Patch
-- Run this once in Supabase SQL Editor if schema.sql & functions.sql were
-- already executed earlier.
-- ============================================================================

-- 1. Sync existing profiles -> drivers & station_managers
INSERT INTO public.drivers (profile_id, station_id, driver_name, status)
SELECT p.id, p.station_id, p.full_name, CASE WHEN p.is_active THEN 'Active' ELSE 'Inactive' END
FROM public.profiles p
WHERE p.role = 'driver'
ON CONFLICT (profile_id) DO UPDATE
SET station_id = EXCLUDED.station_id,
    driver_name = EXCLUDED.driver_name,
    status = EXCLUDED.status;

INSERT INTO public.station_managers (station_id, profile_id)
SELECT p.station_id, p.id
FROM public.profiles p
WHERE p.role = 'manager' AND p.is_active = true AND p.station_id IS NOT NULL
ON CONFLICT (station_id, profile_id) DO NOTHING;

UPDATE public.stations s
SET manager_id = p.id
FROM public.profiles p
WHERE p.role = 'manager'
  AND p.is_active = true
  AND p.station_id = s.id
  AND s.manager_id IS NULL;

-- 2. Trigger: profiles -> station_managers & stations.manager_id
CREATE OR REPLACE FUNCTION public.sync_manager_station()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.role = 'manager' AND NEW.is_active = true AND NEW.station_id IS NOT NULL THEN
        INSERT INTO public.station_managers (station_id, profile_id)
        VALUES (NEW.station_id, NEW.id)
        ON CONFLICT (station_id, profile_id) DO NOTHING;

        UPDATE public.stations
        SET manager_id = NEW.id
        WHERE id = NEW.station_id AND manager_id IS NULL;
    ELSIF TG_OP = 'UPDATE' AND (NEW.role <> 'manager' OR NEW.is_active = false) THEN
        UPDATE public.stations
        SET manager_id = NULL
        WHERE manager_id = NEW.id;

        DELETE FROM public.station_managers
        WHERE profile_id = NEW.id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_sync_manager_station
    AFTER INSERT OR UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.sync_manager_station();

-- 3. Trigger: stations.manager_id -> station_managers & profiles.station_id
CREATE OR REPLACE FUNCTION public.sync_station_manager_link()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND OLD.manager_id IS NOT NULL AND NEW.manager_id IS DISTINCT FROM OLD.manager_id THEN
        DELETE FROM public.station_managers
        WHERE station_id = NEW.id AND profile_id = OLD.manager_id;
    END IF;

    IF NEW.manager_id IS NOT NULL THEN
        INSERT INTO public.station_managers (station_id, profile_id)
        VALUES (NEW.id, NEW.manager_id)
        ON CONFLICT (station_id, profile_id) DO NOTHING;

        UPDATE public.profiles
        SET station_id = NEW.id
        WHERE id = NEW.manager_id AND station_id IS NULL AND role = 'manager';
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_sync_station_manager_link
    AFTER INSERT OR UPDATE ON public.stations
    FOR EACH ROW EXECUTE FUNCTION public.sync_station_manager_link();

-- 4. Update update_order_status to sync delivery status on cancellation
CREATE OR REPLACE FUNCTION public.update_order_status(
    p_order_id UUID,
    p_new_status TEXT,
    p_cancellation_reason TEXT DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_order public.orders;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager', 'cashier') THEN
        RAISE EXCEPTION 'Unauthorized: only owner, manager, or cashier can update order status.';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.';
    END IF;

    IF NOT public.user_has_station_access(v_order.station_id) THEN
        RAISE EXCEPTION 'Unauthorized: no access to this station order.';
    END IF;

    IF v_order.order_status = 'Cancelled' THEN
        RAISE EXCEPTION 'Order is already cancelled.';
    END IF;

    IF p_new_status = 'Cancelled' AND NULLIF(TRIM(p_cancellation_reason), '') IS NULL THEN
        RAISE EXCEPTION 'A cancellation reason is required when cancelling an order.';
    END IF;

    UPDATE public.orders
    SET order_status = p_new_status,
        cancellation_reason = CASE WHEN p_new_status = 'Cancelled' THEN TRIM(p_cancellation_reason) ELSE cancellation_reason END,
        cancelled_by = CASE WHEN p_new_status = 'Cancelled' THEN (SELECT auth.uid()) ELSE cancelled_by END,
        cancelled_at = CASE WHEN p_new_status = 'Cancelled' THEN now() ELSE cancelled_at END
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    IF p_new_status = 'Cancelled' THEN
        DELETE FROM public.deliveries
        WHERE order_id = p_order_id AND delivery_status = 'Pending Assignment';

        UPDATE public.deliveries
        SET delivery_status = 'Failed',
            failure_reason = 'Order cancelled: ' || TRIM(p_cancellation_reason)
        WHERE order_id = p_order_id AND delivery_status NOT IN ('Delivered', 'Failed');
    END IF;

    PERFORM public.write_audit_log(
        'UPDATE_ORDER_STATUS',
        'orders',
        v_order.id,
        'Order ' || v_order.order_number || ' status changed to ' || p_new_status,
        jsonb_build_object('new_status', p_new_status, 'reason', p_cancellation_reason)
    );

    RETURN v_order;
END;
$$;

-- 5. Ensure every active station has at least one driver if drivers table is empty
INSERT INTO public.drivers (station_id, driver_name, contact_number, status)
SELECT s.id, 'Station Driver - ' || s.station_code, s.contact_number, 'Active'
FROM public.stations s
WHERE NOT EXISTS (
    SELECT 1 FROM public.drivers d WHERE d.station_id = s.id AND d.status = 'Active'
);
