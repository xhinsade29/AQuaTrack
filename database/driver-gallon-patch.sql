-- ============================================================================
-- AquaTrack: Driver Gallon Status Update Patch (database/driver-gallon-patch.sql)
-- Run once in Supabase SQL Editor to allow Drivers to view and update
-- container/gallon status after pickup and delivery.
-- ============================================================================

DROP POLICY IF EXISTS container_tx_select ON public.container_transactions;
CREATE POLICY container_tx_select ON public.container_transactions
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR (
            public.current_user_role() IN ('manager', 'cashier')
            AND public.user_has_station_access(station_id)
        )
        OR (
            public.current_user_role() = 'driver'
            AND EXISTS (
                SELECT 1 FROM public.deliveries d
                WHERE d.order_id = container_transactions.order_id
                  AND d.driver_id = public.current_driver_id()
            )
        )
    )
);

CREATE OR REPLACE FUNCTION public.driver_update_gallon_status(
    p_delivery_id UUID,
    p_gallon_action TEXT,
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
