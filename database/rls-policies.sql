-- ============================================================================
-- AquaTrack: Multi-Station Water Refilling MIS
-- Phase 1: Row Level Security (RLS) Policies (database/rls-policies.sql)
-- ============================================================================

-- Enable RLS on all protected tables
ALTER TABLE public.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.station_managers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.system_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.products ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.drivers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.deliveries ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.container_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.sales_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- ============================================================================
-- 1. PROFILES
-- ============================================================================
DROP POLICY IF EXISTS profiles_select_policy ON public.profiles;
CREATE POLICY profiles_select_policy ON public.profiles
FOR SELECT TO authenticated
USING (
    -- Allow users to read their own profile (even to detect inactive state on login)
    id = (SELECT auth.uid())
    OR public.is_owner()
    OR (
        public.current_user_role() = 'manager'
        AND public.user_has_station_access(station_id)
    )
);

DROP POLICY IF EXISTS profiles_update_self_or_owner ON public.profiles;
CREATE POLICY profiles_update_self_or_owner ON public.profiles
FOR UPDATE TO authenticated
USING (
    public.is_owner()
    OR (id = (SELECT auth.uid()) AND public.is_active_user())
)
WITH CHECK (
    public.is_owner()
    OR (id = (SELECT auth.uid()) AND public.is_active_user())
);

-- ============================================================================
-- 2. STATIONS & STATION MANAGERS
-- ============================================================================
DROP POLICY IF EXISTS stations_select_policy ON public.stations;
CREATE POLICY stations_select_policy ON public.stations
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR public.user_has_station_access(id)
    )
);

DROP POLICY IF EXISTS stations_owner_insert ON public.stations;
CREATE POLICY stations_owner_insert ON public.stations
FOR INSERT TO authenticated
WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS stations_owner_update ON public.stations;
CREATE POLICY stations_owner_update ON public.stations
FOR UPDATE TO authenticated
USING (public.is_owner())
WITH CHECK (public.is_owner());

DROP POLICY IF EXISTS station_managers_select ON public.station_managers;
CREATE POLICY station_managers_select ON public.station_managers
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner() OR profile_id = (SELECT auth.uid())
    )
);

DROP POLICY IF EXISTS station_managers_owner_manage ON public.station_managers;
CREATE POLICY station_managers_owner_manage ON public.station_managers
FOR ALL TO authenticated
USING (public.is_owner())
WITH CHECK (public.is_owner());

-- ============================================================================
-- 3. SYSTEM SETTINGS
-- ============================================================================
DROP POLICY IF EXISTS system_settings_select ON public.system_settings;
CREATE POLICY system_settings_select ON public.system_settings
FOR SELECT TO authenticated
USING (public.is_active_user());

DROP POLICY IF EXISTS system_settings_owner_manage ON public.system_settings;
CREATE POLICY system_settings_owner_manage ON public.system_settings
FOR ALL TO authenticated
USING (public.is_owner())
WITH CHECK (public.is_owner());

-- ============================================================================
-- 4. PRODUCTS
-- ============================================================================
DROP POLICY IF EXISTS products_select ON public.products;
CREATE POLICY products_select ON public.products
FOR SELECT TO authenticated
USING (public.is_active_user());

DROP POLICY IF EXISTS products_owner_manage ON public.products;
CREATE POLICY products_owner_manage ON public.products
FOR ALL TO authenticated
USING (public.is_owner())
WITH CHECK (public.is_owner());

-- ============================================================================
-- 5. CUSTOMERS
-- ============================================================================
DROP POLICY IF EXISTS customers_select ON public.customers;
CREATE POLICY customers_select ON public.customers
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR (
            public.current_user_role() IN ('manager', 'cashier')
            AND (
                station_id IS NULL
                OR public.user_has_station_access(station_id)
                OR EXISTS (
                    SELECT 1 FROM public.orders o
                    WHERE o.customer_id = customers.id
                      AND public.user_has_station_access(o.station_id)
                )
            )
        )
        OR (
            public.current_user_role() = 'driver'
            AND public.can_driver_view_customer(id)
        )
    )
);

DROP POLICY IF EXISTS customers_insert ON public.customers;
CREATE POLICY customers_insert ON public.customers
FOR INSERT TO authenticated
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND (
        public.is_owner()
        OR public.user_has_station_access(station_id)
    )
);

DROP POLICY IF EXISTS customers_update ON public.customers;
CREATE POLICY customers_update ON public.customers
FOR UPDATE TO authenticated
USING (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND (
        public.is_owner()
        OR station_id IS NULL
        OR public.user_has_station_access(station_id)
    )
)
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND (
        public.is_owner()
        OR station_id IS NULL
        OR public.user_has_station_access(station_id)
    )
);

-- ============================================================================
-- 6. ORDERS & ORDER ITEMS
-- ============================================================================
DROP POLICY IF EXISTS orders_select ON public.orders;
CREATE POLICY orders_select ON public.orders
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
                WHERE d.order_id = orders.id
                  AND d.driver_id = public.current_driver_id()
            )
        )
    )
);

DROP POLICY IF EXISTS orders_insert ON public.orders;
CREATE POLICY orders_insert ON public.orders
FOR INSERT TO authenticated
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND public.user_has_station_access(station_id)
);

DROP POLICY IF EXISTS orders_update ON public.orders;
CREATE POLICY orders_update ON public.orders
FOR UPDATE TO authenticated
USING (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND public.user_has_station_access(station_id)
)
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager', 'cashier')
    AND public.user_has_station_access(station_id)
);

DROP POLICY IF EXISTS order_items_select ON public.order_items;
CREATE POLICY order_items_select ON public.order_items
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND EXISTS (
        SELECT 1 FROM public.orders o
        WHERE o.id = order_items.order_id
          AND (
              public.is_owner()
              OR (public.current_user_role() IN ('manager', 'cashier') AND public.user_has_station_access(o.station_id))
              OR (
                  public.current_user_role() = 'driver'
                  AND EXISTS (
                      SELECT 1 FROM public.deliveries d
                      WHERE d.order_id = o.id AND d.driver_id = public.current_driver_id()
                  )
              )
          )
    )
);

-- ============================================================================
-- 7. DRIVERS & DELIVERIES
-- ============================================================================
DROP POLICY IF EXISTS drivers_select ON public.drivers;
CREATE POLICY drivers_select ON public.drivers
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR (
            public.current_user_role() IN ('manager', 'cashier')
            AND (station_id IS NULL OR public.user_has_station_access(station_id))
        )
        OR profile_id = (SELECT auth.uid())
    )
);

DROP POLICY IF EXISTS drivers_manage ON public.drivers;
CREATE POLICY drivers_manage ON public.drivers
FOR ALL TO authenticated
USING (
    public.current_user_role() IN ('owner', 'manager')
    AND (public.is_owner() OR public.user_has_station_access(station_id))
)
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager')
    AND (public.is_owner() OR public.user_has_station_access(station_id))
);

DROP POLICY IF EXISTS deliveries_select ON public.deliveries;
CREATE POLICY deliveries_select ON public.deliveries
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
            AND driver_id = public.current_driver_id()
        )
    )
);

DROP POLICY IF EXISTS deliveries_manage_staff ON public.deliveries;
CREATE POLICY deliveries_manage_staff ON public.deliveries
FOR ALL TO authenticated
USING (
    public.current_user_role() IN ('owner', 'manager')
    AND public.user_has_station_access(station_id)
)
WITH CHECK (
    public.current_user_role() IN ('owner', 'manager')
    AND public.user_has_station_access(station_id)
);

-- ============================================================================
-- 8. CONTAINER TRANSACTIONS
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

-- Note: Direct client INSERT/UPDATE/DELETE disabled on container_transactions;
-- all writes go through validated transactional RPC public.record_container_transaction().

-- ============================================================================
-- 9. SALES TRANSACTIONS & PAYMENT RECORDS
-- ============================================================================
DROP POLICY IF EXISTS sales_tx_select ON public.sales_transactions;
CREATE POLICY sales_tx_select ON public.sales_transactions
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR (
            public.current_user_role() IN ('manager', 'cashier')
            AND public.user_has_station_access(station_id)
        )
    )
);

DROP POLICY IF EXISTS payment_records_select ON public.payment_records;
CREATE POLICY payment_records_select ON public.payment_records
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND EXISTS (
        SELECT 1 FROM public.sales_transactions st
        WHERE st.id = payment_records.sales_transaction_id
          AND (
              public.is_owner()
              OR (
                  public.current_user_role() IN ('manager', 'cashier')
                  AND public.user_has_station_access(st.station_id)
              )
          )
    )
);

-- Note: Direct client INSERT/UPDATE/DELETE disabled on sales_transactions and payment_records;
-- all writes go through transactional RPCs record_order_payment() & process_payment_correction().

-- ============================================================================
-- 10. AUDIT LOGS (append-only via write_audit_log; read-only for Owner/Manager)
-- ============================================================================
DROP POLICY IF EXISTS audit_logs_select ON public.audit_logs;
CREATE POLICY audit_logs_select ON public.audit_logs
FOR SELECT TO authenticated
USING (
    public.is_active_user() AND (
        public.is_owner()
        OR (public.current_user_role() = 'manager' AND user_id = (SELECT auth.uid()))
    )
);
-- No INSERT, UPDATE, or DELETE policies for authenticated users -> audit logs are immutable.
