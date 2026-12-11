-- ============================================================================
-- AquaTrack: Multi-Station Water Refilling MIS
-- Phase 1: Database Functions, Triggers & Transactional RPCs (database/functions.sql)
-- ============================================================================

-- ============================================================================
-- 1. GENERIC UPDATED_AT TRIGGER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
    NEW.updated_at = now();
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_stations_updated_at BEFORE UPDATE ON public.stations FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_profiles_updated_at BEFORE UPDATE ON public.profiles FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_customers_updated_at BEFORE UPDATE ON public.customers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_products_updated_at BEFORE UPDATE ON public.products FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_orders_updated_at BEFORE UPDATE ON public.orders FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_drivers_updated_at BEFORE UPDATE ON public.drivers FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_deliveries_updated_at BEFORE UPDATE ON public.deliveries FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE TRIGGER trg_sales_tx_updated_at BEFORE UPDATE ON public.sales_transactions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- ============================================================================
-- 2. RLS HELPER FUNCTIONS (SECURITY DEFINER, safe search_path)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(
        (SELECT p.is_active FROM public.profiles p WHERE p.id = (SELECT auth.uid())),
        false
    );
$$;

CREATE OR REPLACE FUNCTION public.current_user_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT p.role
    FROM public.profiles p
    WHERE p.id = (SELECT auth.uid())
      AND p.is_active = true;
$$;

CREATE OR REPLACE FUNCTION public.is_owner()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT COALESCE(public.current_user_role() = 'owner', false);
$$;

CREATE OR REPLACE FUNCTION public.user_has_station_access(p_station_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT CASE
        WHEN p_station_id IS NULL THEN public.is_owner()
        WHEN NOT public.is_active_user() THEN false
        WHEN public.is_owner() THEN true
        ELSE EXISTS (
            SELECT 1
            FROM public.profiles p
            WHERE p.id = (SELECT auth.uid())
              AND p.is_active = true
              AND (
                  p.station_id = p_station_id
                  OR EXISTS (
                      SELECT 1 FROM public.stations s
                      WHERE s.id = p_station_id AND s.manager_id = p.id
                  )
                  OR EXISTS (
                      SELECT 1 FROM public.station_managers sm
                      WHERE sm.station_id = p_station_id AND sm.profile_id = p.id
                  )
              )
        )
    END;
$$;

CREATE OR REPLACE FUNCTION public.current_driver_id()
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT d.id
    FROM public.drivers d
    JOIN public.profiles p ON p.id = d.profile_id
    WHERE d.profile_id = (SELECT auth.uid())
      AND p.is_active = true
      AND d.status = 'Active'
    LIMIT 1;
$$;

CREATE OR REPLACE FUNCTION public.can_driver_view_customer(p_customer_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.deliveries del
        JOIN public.orders o ON o.id = del.order_id
        WHERE o.customer_id = p_customer_id
          AND del.driver_id = public.current_driver_id()
    );
$$;

-- ============================================================================
-- 3. AUTH USER BOOTSTRAP & PROFILE SECURITY TRIGGERS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_profile_count INTEGER;
    v_full_name TEXT;
    v_assigned_role TEXT;
BEGIN
    SELECT COUNT(*) INTO v_profile_count FROM public.profiles;

    v_full_name := COALESCE(
        NULLIF(TRIM(NEW.raw_user_meta_data ->> 'full_name'), ''),
        SPLIT_PART(COALESCE(NEW.email, 'User'), '@', 1)
    );

    -- Bootstrap safety: only the very first account created automatically becomes owner;
    -- all subsequent signups default to 'cashier' unless updated by an owner or SQL seed.
    IF v_profile_count = 0 THEN
        v_assigned_role := 'owner';
    ELSE
        v_assigned_role := 'cashier';
    END IF;

    INSERT INTO public.profiles (id, full_name, email, role, is_active)
    VALUES (
        NEW.id,
        v_full_name,
        COALESCE(NEW.email, NEW.id::TEXT || '@aquatrack.local'),
        v_assigned_role,
        true
    )
    ON CONFLICT (id) DO NOTHING;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Prevent users from modifying their own role, station_id, or active status
CREATE OR REPLACE FUNCTION public.prevent_profile_self_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    -- Allow SQL editor / service_role (where auth.uid() is NULL)
    IF (SELECT auth.uid()) IS NULL THEN
        RETURN NEW;
    END IF;

    IF NOT public.is_owner() THEN
        IF NEW.role IS DISTINCT FROM OLD.role
           OR NEW.station_id IS DISTINCT FROM OLD.station_id
           OR NEW.is_active IS DISTINCT FROM OLD.is_active THEN
            RAISE EXCEPTION 'Access denied: only Business Owners can change user roles, station assignments, or active status.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_prevent_profile_self_escalation
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.prevent_profile_self_escalation();

-- Automatically keep drivers table synced when a profile role becomes 'driver'
CREATE OR REPLACE FUNCTION public.sync_driver_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.role = 'driver' THEN
        INSERT INTO public.drivers (profile_id, station_id, driver_name, status)
        VALUES (
            NEW.id,
            NEW.station_id,
            NEW.full_name,
            CASE WHEN NEW.is_active THEN 'Active' ELSE 'Inactive' END
        )
        ON CONFLICT (profile_id) DO UPDATE
        SET station_id = EXCLUDED.station_id,
            driver_name = EXCLUDED.driver_name,
            status = EXCLUDED.status;
    ELSIF TG_OP = 'UPDATE' AND OLD.role = 'driver' AND NEW.role <> 'driver' THEN
        UPDATE public.drivers
        SET status = 'Inactive'
        WHERE profile_id = NEW.id;
    END IF;
    RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER trg_sync_driver_profile
    AFTER INSERT OR UPDATE ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.sync_driver_profile();

-- Automatically keep stations.manager_id and station_managers synced with profiles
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

-- ============================================================================
-- 4. AUDIT LOGGING HELPER
-- ============================================================================
CREATE OR REPLACE FUNCTION public.write_audit_log(
    p_action TEXT,
    p_table_name TEXT,
    p_record_id UUID,
    p_description TEXT,
    p_metadata JSONB DEFAULT '{}'::jsonb
)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_log_id UUID;
BEGIN
    IF (SELECT auth.uid()) IS NOT NULL AND NOT public.is_active_user() THEN
        RAISE EXCEPTION 'Unauthorized: inactive or unauthenticated user.';
    END IF;

    INSERT INTO public.audit_logs (user_id, action, table_name, record_id, description, metadata)
    VALUES ((SELECT auth.uid()), p_action, p_table_name, p_record_id, p_description, COALESCE(p_metadata, '{}'::jsonb))
    RETURNING id INTO v_log_id;

    RETURN v_log_id;
END;
$$;

-- ============================================================================
-- 5. TRANSACTIONAL RPC: CREATE ORDER WITH ITEMS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.create_order_with_items(
    p_customer_id UUID,
    p_station_id UUID,
    p_order_source TEXT,
    p_fulfilment_type TEXT,
    p_discount NUMERIC DEFAULT 0,
    p_remarks TEXT DEFAULT NULL,
    p_items JSONB DEFAULT '[]'::jsonb,
    p_idempotency_key TEXT DEFAULT NULL
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_order public.orders;
    v_existing public.orders;
    v_item JSONB;
    v_product public.products;
    v_qty INTEGER;
    v_subtotal NUMERIC(12, 2) := 0;
    v_discount NUMERIC(12, 2) := GREATEST(COALESCE(p_discount, 0), 0);
    v_total NUMERIC(12, 2);
    v_customer public.customers;
    v_container_qty INTEGER := 0;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager', 'cashier') THEN
        RAISE EXCEPTION 'Unauthorized: only owner, manager, or cashier can create orders.';
    END IF;

    IF NOT public.user_has_station_access(p_station_id) THEN
        RAISE EXCEPTION 'Unauthorized: you do not have access to the selected station.';
    END IF;

    -- Prevent duplicate submission via idempotency key
    IF p_idempotency_key IS NOT NULL AND TRIM(p_idempotency_key) <> '' THEN
        SELECT * INTO v_existing FROM public.orders WHERE idempotency_key = p_idempotency_key;
        IF FOUND THEN
            RETURN v_existing;
        END IF;
    END IF;

    IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'Validation error: order must contain at least one product item.';
    END IF;

    SELECT * INTO v_customer FROM public.customers WHERE id = p_customer_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Validation error: customer not found.';
    END IF;
    IF v_customer.status <> 'Active' THEN
        RAISE EXCEPTION 'Validation error: cannot create an order for an inactive customer.';
    END IF;

    -- Compute authoritative subtotal from database product prices
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_qty := COALESCE((v_item ->> 'quantity')::INTEGER, 0);
        IF v_qty <= 0 THEN
            RAISE EXCEPTION 'Validation error: item quantity must be greater than zero.';
        END IF;

        SELECT * INTO v_product
        FROM public.products
        WHERE id = (v_item ->> 'product_id')::UUID
          AND is_active = true;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Validation error: product % is invalid or inactive.', v_item ->> 'product_id';
        END IF;

        v_subtotal := v_subtotal + (v_qty * v_product.unit_price);
        IF v_product.requires_container THEN
            v_container_qty := v_container_qty + v_qty;
        END IF;
    END LOOP;

    IF v_discount > v_subtotal THEN
        RAISE EXCEPTION 'Validation error: discount cannot exceed order subtotal.';
    END IF;

    v_total := v_subtotal - v_discount;

    INSERT INTO public.orders (
        customer_id, station_id, order_source, fulfilment_type,
        order_status, subtotal, discount, total_amount,
        remarks, idempotency_key, created_by
    )
    VALUES (
        p_customer_id, p_station_id, p_order_source, p_fulfilment_type,
        'Pending', v_subtotal, v_discount, v_total,
        NULLIF(TRIM(p_remarks), ''), NULLIF(TRIM(p_idempotency_key), ''), (SELECT auth.uid())
    )
    RETURNING * INTO v_order;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_qty := (v_item ->> 'quantity')::INTEGER;
        SELECT * INTO v_product FROM public.products WHERE id = (v_item ->> 'product_id')::UUID;

        INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
        VALUES (v_order.id, v_product.id, v_qty, v_product.unit_price);
    END LOOP;

    -- Auto-create delivery assignment queue record for Delivery orders
    IF p_fulfilment_type = 'Delivery' THEN
        INSERT INTO public.deliveries (
            order_id, station_id, scheduled_date, service_area,
            delivery_status, containers_to_deliver, remarks
        )
        VALUES (
            v_order.id,
            p_station_id,
            CURRENT_DATE,
            v_customer.service_area,
            'Pending Assignment',
            v_container_qty,
            NULLIF(TRIM(p_remarks), '')
        );
    END IF;

    PERFORM public.write_audit_log(
        'CREATE_ORDER',
        'orders',
        v_order.id,
        'Created order ' || v_order.order_number || ' for customer ' || v_customer.full_name,
        jsonb_build_object('total_amount', v_total, 'fulfilment_type', p_fulfilment_type)
    );

    RETURN v_order;
END;
$$;

-- ============================================================================
-- 6. TRANSACTIONAL RPC: UPDATE ORDER WITH ITEMS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_order_with_items(
    p_order_id UUID,
    p_order_source TEXT,
    p_fulfilment_type TEXT,
    p_discount NUMERIC DEFAULT 0,
    p_remarks TEXT DEFAULT NULL,
    p_items JSONB DEFAULT '[]'::jsonb
)
RETURNS public.orders
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_order public.orders;
    v_customer public.customers;
    v_item JSONB;
    v_product public.products;
    v_qty INTEGER;
    v_subtotal NUMERIC(12, 2) := 0;
    v_discount NUMERIC(12, 2) := GREATEST(COALESCE(p_discount, 0), 0);
    v_total NUMERIC(12, 2);
    v_container_qty INTEGER := 0;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager', 'cashier') THEN
        RAISE EXCEPTION 'Unauthorized: only owner, manager, or cashier can edit orders.';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.';
    END IF;

    IF NOT public.user_has_station_access(v_order.station_id) THEN
        RAISE EXCEPTION 'Unauthorized: no access to this station order.';
    END IF;

    IF v_order.order_status IN ('Completed', 'Cancelled') THEN
        RAISE EXCEPTION 'Cannot edit an order that is already %.', v_order.order_status;
    END IF;

    IF EXISTS (SELECT 1 FROM public.sales_transactions st WHERE st.order_id = p_order_id AND st.amount_paid > 0) THEN
        RAISE EXCEPTION 'Cannot edit order items after payment has been recorded. Process a payment correction first.';
    END IF;

    IF p_items IS NULL OR jsonb_array_length(p_items) = 0 THEN
        RAISE EXCEPTION 'Validation error: order must have at least one item.';
    END IF;

    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_qty := COALESCE((v_item ->> 'quantity')::INTEGER, 0);
        IF v_qty <= 0 THEN
            RAISE EXCEPTION 'Validation error: item quantity must be greater than zero.';
        END IF;

        SELECT * INTO v_product FROM public.products WHERE id = (v_item ->> 'product_id')::UUID AND is_active = true;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Validation error: product is invalid or inactive.';
        END IF;

        v_subtotal := v_subtotal + (v_qty * v_product.unit_price);
        IF v_product.requires_container THEN
            v_container_qty := v_container_qty + v_qty;
        END IF;
    END LOOP;

    IF v_discount > v_subtotal THEN
        RAISE EXCEPTION 'Validation error: discount cannot exceed subtotal.';
    END IF;

    v_total := v_subtotal - v_discount;

    DELETE FROM public.order_items WHERE order_id = p_order_id;
    FOR v_item IN SELECT * FROM jsonb_array_elements(p_items)
    LOOP
        v_qty := (v_item ->> 'quantity')::INTEGER;
        SELECT * INTO v_product FROM public.products WHERE id = (v_item ->> 'product_id')::UUID;
        INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
        VALUES (p_order_id, v_product.id, v_qty, v_product.unit_price);
    END LOOP;

    UPDATE public.orders
    SET order_source = p_order_source,
        fulfilment_type = p_fulfilment_type,
        subtotal = v_subtotal,
        discount = v_discount,
        total_amount = v_total,
        remarks = NULLIF(TRIM(p_remarks), '')
    WHERE id = p_order_id
    RETURNING * INTO v_order;

    SELECT * INTO v_customer FROM public.customers WHERE id = v_order.customer_id;

    IF p_fulfilment_type = 'Delivery' THEN
        INSERT INTO public.deliveries (order_id, station_id, scheduled_date, service_area, delivery_status, containers_to_deliver)
        VALUES (v_order.id, v_order.station_id, CURRENT_DATE, v_customer.service_area, 'Pending Assignment', v_container_qty)
        ON CONFLICT (order_id) DO UPDATE
        SET containers_to_deliver = EXCLUDED.containers_to_deliver;
    ELSE
        DELETE FROM public.deliveries WHERE order_id = v_order.id AND delivery_status = 'Pending Assignment';
    END IF;

    PERFORM public.write_audit_log('UPDATE_ORDER', 'orders', v_order.id, 'Updated order ' || v_order.order_number);
    RETURN v_order;
END;
$$;

-- ============================================================================
-- 7. TRANSACTIONAL RPC: UPDATE ORDER STATUS (with cancellation reason)
-- ============================================================================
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

-- ============================================================================
-- 8. TRANSACTIONAL RPC: CONTAINER TRANSACTIONS & BALANCE ENFORCEMENT
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_container_transaction(
    p_customer_id UUID,
    p_station_id UUID,
    p_transaction_type TEXT,
    p_quantity INTEGER DEFAULT 0,
    p_deposit_amount NUMERIC DEFAULT 0,
    p_order_id UUID DEFAULT NULL,
    p_direction TEXT DEFAULT 'increase', -- Used for Adjustment: 'increase' | 'decrease'
    p_remarks TEXT DEFAULT NULL
)
RETURNS public.container_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_uid UUID := (SELECT auth.uid());
    v_current_outstanding INTEGER := 0;
    v_current_deposit NUMERIC(12, 2) := 0;
    v_balance_effect INTEGER := 0;
    v_deposit_effect NUMERIC(12, 2) := 0;
    v_approved_by UUID := NULL;
    v_tx public.container_transactions;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager', 'cashier') THEN
        RAISE EXCEPTION 'Unauthorized: you do not have permission to record container transactions.';
    END IF;

    IF NOT public.user_has_station_access(p_station_id) THEN
        RAISE EXCEPTION 'Unauthorized: you do not have access to this station.';
    END IF;

    -- Lock customer row to serialize concurrent container balance updates
    PERFORM 1 FROM public.customers WHERE id = p_customer_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Customer not found.';
    END IF;

    SELECT
        COALESCE(SUM(balance_effect), 0)::INTEGER,
        COALESCE(SUM(deposit_effect), 0)::NUMERIC(12, 2)
    INTO v_current_outstanding, v_current_deposit
    FROM public.container_transactions
    WHERE customer_id = p_customer_id;

    IF p_transaction_type = 'Issued' THEN
        IF COALESCE(p_quantity, 0) <= 0 THEN
            RAISE EXCEPTION 'Issued quantity must be greater than zero.';
        END IF;
        v_balance_effect := p_quantity;
        p_deposit_amount := 0;

    ELSIF p_transaction_type = 'Returned' THEN
        IF COALESCE(p_quantity, 0) <= 0 THEN
            RAISE EXCEPTION 'Returned quantity must be greater than zero.';
        END IF;
        IF p_quantity > v_current_outstanding THEN
            RAISE EXCEPTION 'Invalid return: customer only has % outstanding container(s). Use an authorized Adjustment if correcting records.', v_current_outstanding;
        END IF;
        v_balance_effect := -p_quantity;
        p_deposit_amount := 0;

    ELSIF p_transaction_type = 'Deposit Received' THEN
        IF COALESCE(p_deposit_amount, 0) <= 0 THEN
            RAISE EXCEPTION 'Deposit amount must be greater than zero.';
        END IF;
        p_quantity := 0;
        v_deposit_effect := p_deposit_amount;

    ELSIF p_transaction_type = 'Deposit Refunded' THEN
        IF COALESCE(p_deposit_amount, 0) <= 0 THEN
            RAISE EXCEPTION 'Refund amount must be greater than zero.';
        END IF;
        IF p_deposit_amount > v_current_deposit THEN
            RAISE EXCEPTION 'Invalid refund: customer net deposit balance is only %.', v_current_deposit;
        END IF;
        p_quantity := 0;
        v_deposit_effect := -p_deposit_amount;

    ELSIF p_transaction_type = 'Adjustment' THEN
        IF v_role NOT IN ('owner', 'manager') THEN
            RAISE EXCEPTION 'Authorization required: only Business Owners or Station Managers can record container adjustments.';
        END IF;
        IF NULLIF(TRIM(p_remarks), '') IS NULL THEN
            RAISE EXCEPTION 'A detailed reason (remarks) is required for every container adjustment.';
        END IF;
        IF COALESCE(p_quantity, 0) <= 0 THEN
            RAISE EXCEPTION 'Adjustment quantity must be greater than zero.';
        END IF;
        IF p_direction = 'decrease' THEN
            IF p_quantity > v_current_outstanding THEN
                RAISE EXCEPTION 'Adjustment cannot reduce outstanding containers below zero (current: %).', v_current_outstanding;
            END IF;
            v_balance_effect := -p_quantity;
        ELSE
            v_balance_effect := p_quantity;
        END IF;
        p_deposit_amount := 0;
        v_approved_by := v_uid;

    ELSIF p_transaction_type = 'Lost/Damaged' THEN
        IF v_role NOT IN ('owner', 'manager') THEN
            RAISE EXCEPTION 'Authorization required: only Business Owners or Station Managers can approve Lost/Damaged container write-offs.';
        END IF;
        IF NULLIF(TRIM(p_remarks), '') IS NULL THEN
            RAISE EXCEPTION 'A reason (remarks) is required for Lost/Damaged container records.';
        END IF;
        IF COALESCE(p_quantity, 0) <= 0 THEN
            RAISE EXCEPTION 'Lost/Damaged quantity must be greater than zero.';
        END IF;
        IF p_quantity > v_current_outstanding THEN
            RAISE EXCEPTION 'Lost/Damaged quantity (%) exceeds customer outstanding balance (%).', p_quantity, v_current_outstanding;
        END IF;
        v_balance_effect := -p_quantity;
        p_deposit_amount := 0;
        v_approved_by := v_uid;

    ELSE
        RAISE EXCEPTION 'Unsupported container transaction type: %', p_transaction_type;
    END IF;

    INSERT INTO public.container_transactions (
        customer_id, order_id, station_id, transaction_type,
        quantity, balance_effect, deposit_amount, deposit_effect,
        recorded_by, approved_by, remarks
    )
    VALUES (
        p_customer_id, p_order_id, p_station_id, p_transaction_type,
        p_quantity, v_balance_effect, p_deposit_amount, v_deposit_effect,
        v_uid, v_approved_by, NULLIF(TRIM(p_remarks), '')
    )
    RETURNING * INTO v_tx;

    PERFORM public.write_audit_log(
        'CONTAINER_' || UPPER(REPLACE(p_transaction_type, '/', '_')),
        'container_transactions',
        v_tx.id,
        p_transaction_type || ' recorded (' || COALESCE(NULLIF(p_quantity, 0)::TEXT, p_deposit_amount::TEXT) || ')',
        jsonb_build_object(
            'customer_id', p_customer_id,
            'balance_effect', v_balance_effect,
            'deposit_effect', v_deposit_effect,
            'remarks', p_remarks
        )
    );

    RETURN v_tx;
END;
$$;

-- ============================================================================
-- 9. TRANSACTIONAL RPC: ASSIGN DELIVERY
-- ============================================================================
CREATE OR REPLACE FUNCTION public.assign_delivery(
    p_delivery_id UUID,
    p_driver_id UUID,
    p_scheduled_date DATE,
    p_service_area TEXT,
    p_containers_to_deliver INTEGER DEFAULT NULL,
    p_remarks TEXT DEFAULT NULL
)
RETURNS public.deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_delivery public.deliveries;
    v_driver public.drivers;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager') THEN
        RAISE EXCEPTION 'Unauthorized: only Business Owners or Station Managers can assign deliveries.';
    END IF;

    SELECT * INTO v_delivery FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Delivery record not found.';
    END IF;

    IF NOT public.user_has_station_access(v_delivery.station_id) THEN
        RAISE EXCEPTION 'Unauthorized: no access to this station delivery.';
    END IF;

    SELECT * INTO v_driver FROM public.drivers WHERE id = p_driver_id AND status = 'Active';
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Selected driver not found or inactive.';
    END IF;

    UPDATE public.deliveries
    SET driver_id = p_driver_id,
        scheduled_date = COALESCE(p_scheduled_date, scheduled_date),
        service_area = COALESCE(NULLIF(TRIM(p_service_area), ''), service_area),
        containers_to_deliver = COALESCE(p_containers_to_deliver, containers_to_deliver),
        delivery_status = 'Assigned',
        remarks = COALESCE(NULLIF(TRIM(p_remarks), ''), remarks)
    WHERE id = p_delivery_id
    RETURNING * INTO v_delivery;

    UPDATE public.orders
    SET order_status = 'Assigned for Delivery'
    WHERE id = v_delivery.order_id
      AND order_status IN ('Pending', 'Confirmed', 'Preparing', 'Ready for Pickup');

    PERFORM public.write_audit_log(
        'ASSIGN_DELIVERY',
        'deliveries',
        v_delivery.id,
        'Assigned delivery ' || v_delivery.delivery_number || ' to ' || v_driver.driver_name
    );

    RETURN v_delivery;
END;
$$;

-- ============================================================================
-- 10. TRANSACTIONAL RPC: UPDATE DELIVERY PROGRESS & SYNC ORDER/CONTAINERS
-- ============================================================================
CREATE OR REPLACE FUNCTION public.update_delivery_progress(
    p_delivery_id UUID,
    p_new_status TEXT,
    p_empty_collected INTEGER DEFAULT 0,
    p_failure_reason TEXT DEFAULT NULL,
    p_remarks TEXT DEFAULT NULL
)
RETURNS public.deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_uid UUID := (SELECT auth.uid());
    v_delivery public.deliveries;
    v_order public.orders;
    v_driver_id UUID;
    v_current_outstanding INTEGER := 0;
BEGIN
    v_role := public.current_user_role();
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: inactive or unauthenticated user.';
    END IF;

    SELECT * INTO v_delivery FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Delivery record not found.';
    END IF;

    IF v_role = 'driver' THEN
        v_driver_id := public.current_driver_id();
        IF v_driver_id IS NULL OR v_delivery.driver_id IS DISTINCT FROM v_driver_id THEN
            RAISE EXCEPTION 'Unauthorized: drivers can only update deliveries assigned to them.';
        END IF;
    ELSIF v_role IN ('owner', 'manager') THEN
        IF NOT public.user_has_station_access(v_delivery.station_id) THEN
            RAISE EXCEPTION 'Unauthorized: no access to this station delivery.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unauthorized: role % cannot update delivery fulfilment status.', v_role;
    END IF;

    IF v_delivery.delivery_status = 'Delivered' THEN
        RAISE EXCEPTION 'Delivery is already marked as Delivered.';
    END IF;

    IF p_new_status = 'Failed' AND NULLIF(TRIM(p_failure_reason), '') IS NULL THEN
        RAISE EXCEPTION 'A failure reason is required when marking a delivery as Failed.';
    END IF;

    IF COALESCE(p_empty_collected, 0) < 0 THEN
        RAISE EXCEPTION 'Empty containers collected cannot be negative.';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = v_delivery.order_id FOR UPDATE;

    UPDATE public.deliveries
    SET delivery_status = p_new_status,
        empty_containers_collected = CASE WHEN p_new_status = 'Delivered' THEN COALESCE(p_empty_collected, 0) ELSE empty_containers_collected END,
        delivered_at = CASE WHEN p_new_status = 'Delivered' THEN now() ELSE delivered_at END,
        failure_reason = CASE WHEN p_new_status = 'Failed' THEN TRIM(p_failure_reason) ELSE failure_reason END,
        remarks = COALESCE(NULLIF(TRIM(p_remarks), ''), remarks)
    WHERE id = p_delivery_id
    RETURNING * INTO v_delivery;

    IF p_new_status = 'Delivered' THEN
        UPDATE public.orders
        SET order_status = 'Completed'
        WHERE id = v_order.id;

        -- Automatically record container issuance and empty returns consistently
        IF v_delivery.containers_to_deliver > 0 THEN
            INSERT INTO public.container_transactions (
                customer_id, order_id, station_id, transaction_type,
                quantity, balance_effect, deposit_amount, deposit_effect,
                recorded_by, remarks
            )
            VALUES (
                v_order.customer_id, v_order.id, v_delivery.station_id, 'Issued',
                v_delivery.containers_to_deliver, v_delivery.containers_to_deliver, 0, 0,
                v_uid, 'Auto-recorded on delivery completion (' || v_delivery.delivery_number || ')'
            );
        END IF;

        IF COALESCE(p_empty_collected, 0) > 0 THEN
            SELECT COALESCE(SUM(balance_effect), 0)::INTEGER
            INTO v_current_outstanding
            FROM public.container_transactions
            WHERE customer_id = v_order.customer_id;

            IF p_empty_collected > v_current_outstanding THEN
                RAISE EXCEPTION 'Collected empties (%) exceed customer outstanding balance (%). Please verify count.', p_empty_collected, v_current_outstanding;
            END IF;

            INSERT INTO public.container_transactions (
                customer_id, order_id, station_id, transaction_type,
                quantity, balance_effect, deposit_amount, deposit_effect,
                recorded_by, remarks
            )
            VALUES (
                v_order.customer_id, v_order.id, v_delivery.station_id, 'Returned',
                p_empty_collected, -p_empty_collected, 0, 0,
                v_uid, 'Empties collected on delivery (' || v_delivery.delivery_number || ')'
            );
        END IF;
    ELSIF p_new_status IN ('Assigned', 'Out for Delivery', 'Rescheduled') THEN
        UPDATE public.orders
        SET order_status = 'Assigned for Delivery'
        WHERE id = v_order.id AND order_status NOT IN ('Completed', 'Cancelled');
    END IF;

    PERFORM public.write_audit_log(
        'UPDATE_DELIVERY',
        'deliveries',
        v_delivery.id,
        'Delivery ' || v_delivery.delivery_number || ' updated to ' || p_new_status,
        jsonb_build_object('empty_collected', p_empty_collected, 'failure_reason', p_failure_reason)
    );

    RETURN v_delivery;
END;
$$;

-- ============================================================================
-- 10B. TRANSACTIONAL RPC: DRIVER GALLON STATUS UPDATE (after pickup/delivery)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.driver_update_gallon_status(
    p_delivery_id UUID,
    p_gallon_action TEXT, -- 'Returned' | 'Issued' | 'Swap'
    p_issued_qty INTEGER DEFAULT 0,
    p_returned_qty INTEGER DEFAULT 0,
    p_remarks TEXT DEFAULT NULL
)
RETURNS public.deliveries
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_uid UUID := (SELECT auth.uid());
    v_delivery public.deliveries;
    v_order public.orders;
    v_driver_id UUID;
    v_current_outstanding INTEGER := 0;
BEGIN
    v_role := public.current_user_role();
    IF v_role IS NULL THEN
        RAISE EXCEPTION 'Unauthorized: inactive or unauthenticated user.';
    END IF;

    SELECT * INTO v_delivery FROM public.deliveries WHERE id = p_delivery_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Delivery record not found.';
    END IF;

    IF v_role = 'driver' THEN
        v_driver_id := public.current_driver_id();
        IF v_driver_id IS NULL OR v_delivery.driver_id IS DISTINCT FROM v_driver_id THEN
            RAISE EXCEPTION 'Unauthorized: drivers can only update gallons on deliveries assigned to them.';
        END IF;
    ELSIF v_role IN ('owner', 'manager') THEN
        IF NOT public.user_has_station_access(v_delivery.station_id) THEN
            RAISE EXCEPTION 'Unauthorized: no access to this station delivery.';
        END IF;
    ELSE
        RAISE EXCEPTION 'Unauthorized: role % cannot update driver gallon status.', v_role;
    END IF;

    IF COALESCE(p_issued_qty, 0) < 0 OR COALESCE(p_returned_qty, 0) < 0 THEN
        RAISE EXCEPTION 'Validation error: gallon quantities cannot be negative.';
    END IF;

    IF COALESCE(p_issued_qty, 0) = 0 AND COALESCE(p_returned_qty, 0) = 0 THEN
        RAISE EXCEPTION 'Validation error: enter at least one issued or returned gallon quantity.';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = v_delivery.order_id FOR UPDATE;
    PERFORM 1 FROM public.customers WHERE id = v_order.customer_id FOR UPDATE;

    IF COALESCE(p_issued_qty, 0) > 0 THEN
        INSERT INTO public.container_transactions (
            customer_id, order_id, station_id, transaction_type,
            quantity, balance_effect, deposit_amount, deposit_effect,
            recorded_by, remarks
        )
        VALUES (
            v_order.customer_id, v_order.id, v_delivery.station_id, 'Issued',
            p_issued_qty, p_issued_qty, 0, 0,
            v_uid, COALESCE(NULLIF(TRIM(p_remarks), ''), 'Driver gallon update (' || v_delivery.delivery_number || ')')
        );
    END IF;

    IF COALESCE(p_returned_qty, 0) > 0 THEN
        SELECT COALESCE(SUM(balance_effect), 0)::INTEGER
        INTO v_current_outstanding
        FROM public.container_transactions
        WHERE customer_id = v_order.customer_id;

        IF p_returned_qty > v_current_outstanding THEN
            RAISE EXCEPTION 'Returned gallons (%) exceed customer outstanding balance (%).', p_returned_qty, v_current_outstanding;
        END IF;

        INSERT INTO public.container_transactions (
            customer_id, order_id, station_id, transaction_type,
            quantity, balance_effect, deposit_amount, deposit_effect,
            recorded_by, remarks
        )
        VALUES (
            v_order.customer_id, v_order.id, v_delivery.station_id, 'Returned',
            p_returned_qty, -p_returned_qty, 0, 0,
            v_uid, COALESCE(NULLIF(TRIM(p_remarks), ''), 'Driver empty gallon collection (' || v_delivery.delivery_number || ')')
        );

        UPDATE public.deliveries
        SET empty_containers_collected = empty_containers_collected + p_returned_qty,
            remarks = COALESCE(NULLIF(TRIM(p_remarks), ''), remarks)
        WHERE id = p_delivery_id
        RETURNING * INTO v_delivery;
    ELSIF NULLIF(TRIM(p_remarks), '') IS NOT NULL THEN
        UPDATE public.deliveries
        SET remarks = TRIM(p_remarks)
        WHERE id = p_delivery_id
        RETURNING * INTO v_delivery;
    END IF;

    PERFORM public.write_audit_log(
        'DRIVER_GALLON_UPDATE',
        'deliveries',
        v_delivery.id,
        'Driver updated gallon status (' || p_gallon_action || ') on ' || v_delivery.delivery_number,
        jsonb_build_object('issued_qty', p_issued_qty, 'returned_qty', p_returned_qty, 'remarks', p_remarks)
    );

    RETURN v_delivery;
END;
$$;

-- ============================================================================
-- 11. TRANSACTIONAL RPC: RECORD ORDER PAYMENT (prevents duplicate sales)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.record_order_payment(
    p_order_id UUID,
    p_amount NUMERIC,
    p_discount NUMERIC DEFAULT NULL,
    p_payment_method TEXT DEFAULT 'Cash',
    p_reference_number TEXT DEFAULT NULL,
    p_notes TEXT DEFAULT NULL
)
RETURNS public.sales_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_uid UUID := (SELECT auth.uid());
    v_order public.orders;
    v_sale public.sales_transactions;
    v_effective_discount NUMERIC(12, 2);
    v_effective_total NUMERIC(12, 2);
    v_new_paid NUMERIC(12, 2);
    v_new_status TEXT;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager', 'cashier') THEN
        RAISE EXCEPTION 'Unauthorized: only owner, manager, or cashier can record payments.';
    END IF;

    IF COALESCE(p_amount, 0) <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be greater than zero.';
    END IF;

    SELECT * INTO v_order FROM public.orders WHERE id = p_order_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Order not found.';
    END IF;

    IF NOT public.user_has_station_access(v_order.station_id) THEN
        RAISE EXCEPTION 'Unauthorized: no access to this station.';
    END IF;

    IF v_order.order_status = 'Cancelled' THEN
        RAISE EXCEPTION 'Cannot record payment for a cancelled order.';
    END IF;

    SELECT * INTO v_sale FROM public.sales_transactions WHERE order_id = p_order_id FOR UPDATE;

    IF NOT FOUND THEN
        v_effective_discount := COALESCE(p_discount, v_order.discount);
        IF v_effective_discount < 0 OR v_effective_discount > v_order.subtotal THEN
            RAISE EXCEPTION 'Invalid discount amount.';
        END IF;

        v_effective_total := v_order.subtotal - v_effective_discount;
        IF p_amount > v_effective_total THEN
            RAISE EXCEPTION 'Payment amount (%) exceeds order total (%).', p_amount, v_effective_total;
        END IF;

        IF v_effective_discount IS DISTINCT FROM v_order.discount THEN
            UPDATE public.orders
            SET discount = v_effective_discount,
                total_amount = v_effective_total
            WHERE id = p_order_id;
        END IF;

        v_new_status := CASE WHEN p_amount >= v_effective_total THEN 'Paid' ELSE 'Partially Paid' END;

        INSERT INTO public.sales_transactions (
            order_id, customer_id, station_id, cashier_id,
            subtotal, discount, total_amount, amount_paid,
            payment_method, payment_status, remarks
        )
        VALUES (
            v_order.id, v_order.customer_id, v_order.station_id, v_uid,
            v_order.subtotal, v_effective_discount, v_effective_total, p_amount,
            p_payment_method, v_new_status, NULLIF(TRIM(p_notes), '')
        )
        RETURNING * INTO v_sale;
    ELSE
        IF v_sale.payment_status = 'Paid' THEN
            RAISE EXCEPTION 'Duplicate payment prevented: order % is already fully paid.', v_order.order_number;
        END IF;

        v_new_paid := v_sale.amount_paid + p_amount;
        IF v_new_paid > v_sale.total_amount THEN
            RAISE EXCEPTION 'Payment amount (%) exceeds remaining balance (%).', p_amount, (v_sale.total_amount - v_sale.amount_paid);
        END IF;

        v_new_status := CASE WHEN v_new_paid >= v_sale.total_amount THEN 'Paid' ELSE 'Partially Paid' END;

        UPDATE public.sales_transactions
        SET amount_paid = v_new_paid,
            payment_method = p_payment_method,
            payment_status = v_new_status
        WHERE id = v_sale.id
        RETURNING * INTO v_sale;
    END IF;

    INSERT INTO public.payment_records (
        sales_transaction_id, record_type, amount, payment_method,
        reference_number, notes, recorded_by
    )
    VALUES (
        v_sale.id, 'Payment', p_amount, p_payment_method,
        NULLIF(TRIM(p_reference_number), ''), NULLIF(TRIM(p_notes), ''), v_uid
    );

    -- If Pickup order is fully paid and still pending/preparing/ready, mark completed automatically if ready or keep workflow smooth
    IF v_order.fulfilment_type = 'Pickup' AND v_new_status = 'Paid' AND v_order.order_status IN ('Pending', 'Confirmed', 'Preparing', 'Ready for Pickup') THEN
        UPDATE public.orders SET order_status = 'Completed' WHERE id = v_order.id;
    END IF;

    PERFORM public.write_audit_log(
        'RECORD_PAYMENT',
        'sales_transactions',
        v_sale.id,
        'Recorded payment of ' || p_amount || ' via ' || p_payment_method || ' for ' || v_order.order_number,
        jsonb_build_object('payment_status', v_new_status, 'reference', p_reference_number)
    );

    RETURN v_sale;
END;
$$;

-- ============================================================================
-- 12. TRANSACTIONAL RPC: PAYMENT REFUND OR CORRECTION (auditable)
-- ============================================================================
CREATE OR REPLACE FUNCTION public.process_payment_correction(
    p_sales_transaction_id UUID,
    p_record_type TEXT, -- 'Refund' | 'Correction'
    p_amount NUMERIC,   -- negative for refund/reduction, positive for upward correction
    p_payment_method TEXT DEFAULT 'Cash',
    p_reference_number TEXT DEFAULT NULL,
    p_reason TEXT DEFAULT NULL
)
RETURNS public.sales_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_role TEXT;
    v_uid UUID := (SELECT auth.uid());
    v_sale public.sales_transactions;
    v_new_paid NUMERIC(12, 2);
    v_new_status TEXT;
BEGIN
    v_role := public.current_user_role();
    IF v_role NOT IN ('owner', 'manager') THEN
        RAISE EXCEPTION 'Authorization required: only Business Owners or Station Managers can process refunds or payment corrections.';
    END IF;

    IF p_record_type NOT IN ('Refund', 'Correction') THEN
        RAISE EXCEPTION 'Invalid record type. Must be Refund or Correction.';
    END IF;

    IF NULLIF(TRIM(p_reason), '') IS NULL THEN
        RAISE EXCEPTION 'A reason is required for refunds and payment corrections.';
    END IF;

    IF COALESCE(p_amount, 0) = 0 THEN
        RAISE EXCEPTION 'Adjustment amount cannot be zero.';
    END IF;

    SELECT * INTO v_sale FROM public.sales_transactions WHERE id = p_sales_transaction_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Sales transaction not found.';
    END IF;

    IF NOT public.user_has_station_access(v_sale.station_id) THEN
        RAISE EXCEPTION 'Unauthorized: no access to this station transaction.';
    END IF;

    IF p_record_type = 'Refund' AND p_amount > 0 THEN
        p_amount := -p_amount;
    END IF;

    v_new_paid := v_sale.amount_paid + p_amount;
    IF v_new_paid < 0 OR v_new_paid > v_sale.total_amount THEN
        RAISE EXCEPTION 'Resulting paid amount (%) is out of valid bounds [0, %].', v_new_paid, v_sale.total_amount;
    END IF;

    IF v_new_paid = 0 AND p_record_type = 'Refund' THEN
        v_new_status := 'Refunded';
    ELSIF v_new_paid = 0 THEN
        v_new_status := 'Unpaid';
    ELSIF v_new_paid >= v_sale.total_amount THEN
        v_new_status := 'Paid';
    ELSE
        v_new_status := 'Partially Paid';
    END IF;

    INSERT INTO public.payment_records (
        sales_transaction_id, record_type, amount, payment_method,
        reference_number, notes, recorded_by, approved_by
    )
    VALUES (
        v_sale.id, p_record_type, p_amount, p_payment_method,
        NULLIF(TRIM(p_reference_number), ''), TRIM(p_reason), v_uid, v_uid
    );

    UPDATE public.sales_transactions
    SET amount_paid = v_new_paid,
        payment_status = v_new_status
    WHERE id = v_sale.id
    RETURNING * INTO v_sale;

    PERFORM public.write_audit_log(
        'PAYMENT_' || UPPER(p_record_type),
        'sales_transactions',
        v_sale.id,
        p_record_type || ' of ' || p_amount || ' on ' || v_sale.transaction_number || ': ' || TRIM(p_reason)
    );

    RETURN v_sale;
END;
$$;
