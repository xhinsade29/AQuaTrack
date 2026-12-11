-- ============================================================================
-- AquaTrack: Multi-Station Water Refilling MIS
-- Phase 1: Core Database Schema (database/schema.sql)
-- Run order:
--   1. database/schema.sql
--   2. database/functions.sql
--   3. database/rls-policies.sql
--   4. database/seed-data.sql (optional demo data)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- SEQUENCES FOR HUMAN-READABLE CODES
-- ============================================================================
CREATE SEQUENCE IF NOT EXISTS seq_station_code START 1;
CREATE SEQUENCE IF NOT EXISTS seq_customer_code START 1;
CREATE SEQUENCE IF NOT EXISTS seq_order_number START 1;
CREATE SEQUENCE IF NOT EXISTS seq_delivery_number START 1;
CREATE SEQUENCE IF NOT EXISTS seq_container_tx_code START 1;
CREATE SEQUENCE IF NOT EXISTS seq_sales_tx_number START 1;

-- ============================================================================
-- 1. STATIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.stations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    station_code TEXT NOT NULL UNIQUE DEFAULT ('STN-' || LPAD(nextval('seq_station_code')::TEXT, 3, '0')),
    station_name TEXT NOT NULL,
    address TEXT NOT NULL,
    contact_number TEXT,
    manager_id UUID, -- FK added after profiles table exists
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 2. PROFILES (extends auth.users)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE,
    role TEXT NOT NULL DEFAULT 'cashier' CHECK (role IN ('owner', 'manager', 'cashier', 'driver')),
    station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Add manager_id foreign key to stations
ALTER TABLE public.stations
    DROP CONSTRAINT IF EXISTS fk_stations_manager;
ALTER TABLE public.stations
    ADD CONSTRAINT fk_stations_manager
    FOREIGN KEY (manager_id) REFERENCES public.profiles(id) ON DELETE SET NULL;

-- Multi-station manager assignments (supports Station Managers overseeing >1 station)
CREATE TABLE IF NOT EXISTS public.station_managers (
    station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
    profile_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (station_id, profile_id)
);

-- ============================================================================
-- 3. SYSTEM SETTINGS (configurable deposit policy & business settings)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.system_settings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    setting_key TEXT NOT NULL UNIQUE,
    setting_value JSONB NOT NULL,
    description TEXT,
    updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 4. CUSTOMERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_code TEXT NOT NULL UNIQUE DEFAULT ('CUST-' || LPAD(nextval('seq_customer_code')::TEXT, 4, '0')),
    full_name TEXT NOT NULL,
    contact_number TEXT NOT NULL,
    address TEXT NOT NULL,
    service_area TEXT NOT NULL,
    customer_type TEXT NOT NULL DEFAULT 'Residential' CHECK (customer_type IN ('Residential', 'Commercial')),
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
    station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 5. PRODUCTS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_name TEXT NOT NULL UNIQUE,
    description TEXT,
    unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    requires_container BOOLEAN NOT NULL DEFAULT true,
    is_active BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 6. ORDERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_number TEXT NOT NULL UNIQUE DEFAULT ('ORD-' || TO_CHAR(now(), 'YYYYMMDD') || '-' || LPAD(nextval('seq_order_number')::TEXT, 4, '0')),
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
    station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
    order_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    order_source TEXT NOT NULL DEFAULT 'Walk-in' CHECK (order_source IN ('Walk-in', 'Phone', 'Text', 'Online', 'Other')),
    fulfilment_type TEXT NOT NULL DEFAULT 'Pickup' CHECK (fulfilment_type IN ('Pickup', 'Delivery')),
    order_status TEXT NOT NULL DEFAULT 'Pending' CHECK (order_status IN (
        'Pending',
        'Confirmed',
        'Preparing',
        'Ready for Pickup',
        'Assigned for Delivery',
        'Completed',
        'Cancelled'
    )),
    subtotal NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
    discount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
    total_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (total_amount >= 0),
    remarks TEXT,
    cancellation_reason TEXT,
    cancelled_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    cancelled_at TIMESTAMPTZ,
    idempotency_key TEXT UNIQUE,
    created_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 7. ORDER ITEMS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    order_id UUID NOT NULL REFERENCES public.orders(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES public.products(id) ON DELETE RESTRICT,
    quantity INTEGER NOT NULL CHECK (quantity > 0),
    unit_price NUMERIC(12, 2) NOT NULL CHECK (unit_price >= 0),
    subtotal NUMERIC(12, 2) GENERATED ALWAYS AS (quantity * unit_price) STORED
);

-- ============================================================================
-- 8. DRIVERS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.drivers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    profile_id UUID UNIQUE REFERENCES public.profiles(id) ON DELETE SET NULL,
    station_id UUID REFERENCES public.stations(id) ON DELETE SET NULL,
    driver_name TEXT NOT NULL,
    contact_number TEXT,
    status TEXT NOT NULL DEFAULT 'Active' CHECK (status IN ('Active', 'Inactive')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 9. DELIVERIES
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    delivery_number TEXT NOT NULL UNIQUE DEFAULT ('DEL-' || TO_CHAR(now(), 'YYYYMMDD') || '-' || LPAD(nextval('seq_delivery_number')::TEXT, 4, '0')),
    order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE CASCADE,
    station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
    driver_id UUID REFERENCES public.drivers(id) ON DELETE SET NULL,
    scheduled_date DATE NOT NULL DEFAULT CURRENT_DATE,
    service_area TEXT NOT NULL,
    delivery_status TEXT NOT NULL DEFAULT 'Pending Assignment' CHECK (delivery_status IN (
        'Pending Assignment',
        'Assigned',
        'Out for Delivery',
        'Delivered',
        'Failed',
        'Rescheduled'
    )),
    containers_to_deliver INTEGER NOT NULL DEFAULT 0 CHECK (containers_to_deliver >= 0),
    empty_containers_collected INTEGER NOT NULL DEFAULT 0 CHECK (empty_containers_collected >= 0),
    delivered_at TIMESTAMPTZ,
    failure_reason TEXT,
    remarks TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 10. CONTAINER TRANSACTIONS (ledger-based tracking; balances derived via view)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.container_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_code TEXT NOT NULL UNIQUE DEFAULT ('CTN-' || TO_CHAR(now(), 'YYYYMMDD') || '-' || LPAD(nextval('seq_container_tx_code')::TEXT, 4, '0')),
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
    order_id UUID REFERENCES public.orders(id) ON DELETE SET NULL,
    station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
    transaction_type TEXT NOT NULL CHECK (transaction_type IN (
        'Issued',
        'Returned',
        'Deposit Received',
        'Deposit Refunded',
        'Adjustment',
        'Lost/Damaged'
    )),
    quantity INTEGER NOT NULL DEFAULT 0 CHECK (quantity >= 0),
    balance_effect INTEGER NOT NULL DEFAULT 0,
    deposit_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (deposit_amount >= 0),
    deposit_effect NUMERIC(12, 2) NOT NULL DEFAULT 0,
    transaction_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    recorded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    approved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    remarks TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT chk_container_tx_values CHECK (
        (transaction_type IN ('Issued', 'Returned', 'Adjustment', 'Lost/Damaged') AND quantity > 0 AND deposit_amount = 0 AND deposit_effect = 0)
        OR
        (transaction_type IN ('Deposit Received', 'Deposit Refunded') AND quantity = 0 AND balance_effect = 0 AND deposit_amount > 0)
    )
);

-- ============================================================================
-- 11. SALES TRANSACTIONS
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.sales_transactions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transaction_number TEXT NOT NULL UNIQUE DEFAULT ('TXN-' || TO_CHAR(now(), 'YYYYMMDD') || '-' || LPAD(nextval('seq_sales_tx_number')::TEXT, 4, '0')),
    order_id UUID NOT NULL UNIQUE REFERENCES public.orders(id) ON DELETE RESTRICT,
    customer_id UUID NOT NULL REFERENCES public.customers(id) ON DELETE RESTRICT,
    station_id UUID NOT NULL REFERENCES public.stations(id) ON DELETE RESTRICT,
    cashier_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    subtotal NUMERIC(12, 2) NOT NULL CHECK (subtotal >= 0),
    discount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
    total_amount NUMERIC(12, 2) NOT NULL CHECK (total_amount >= 0),
    amount_paid NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (amount_paid >= 0),
    payment_method TEXT NOT NULL DEFAULT 'Cash' CHECK (payment_method IN ('Cash', 'GCash', 'Bank Transfer', 'Other')),
    payment_status TEXT NOT NULL DEFAULT 'Unpaid' CHECK (payment_status IN ('Paid', 'Partially Paid', 'Unpaid', 'Refunded')),
    transaction_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    remarks TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 12. PAYMENT RECORDS (supports partial payments, refunds & corrections)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.payment_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sales_transaction_id UUID NOT NULL REFERENCES public.sales_transactions(id) ON DELETE RESTRICT,
    record_type TEXT NOT NULL DEFAULT 'Payment' CHECK (record_type IN ('Payment', 'Refund', 'Correction')),
    amount NUMERIC(12, 2) NOT NULL CHECK (amount <> 0),
    payment_method TEXT NOT NULL CHECK (payment_method IN ('Cash', 'GCash', 'Bank Transfer', 'Other')),
    payment_date TIMESTAMPTZ NOT NULL DEFAULT now(),
    reference_number TEXT,
    notes TEXT,
    recorded_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
    approved_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- 13. AUDIT LOGS (append-only)
-- ============================================================================
CREATE TABLE IF NOT EXISTS public.audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    table_name TEXT NOT NULL,
    record_id UUID,
    description TEXT NOT NULL,
    metadata JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ============================================================================
-- INDEXES FOR FOREIGN KEYS, RLS FILTERING, AND ANALYTICS QUERIES
-- ============================================================================
CREATE INDEX IF NOT EXISTS idx_profiles_role_active ON public.profiles(role, is_active);
CREATE INDEX IF NOT EXISTS idx_profiles_station_id ON public.profiles(station_id);
CREATE INDEX IF NOT EXISTS idx_stations_status ON public.stations(status);
CREATE INDEX IF NOT EXISTS idx_stations_manager_id ON public.stations(manager_id);

CREATE INDEX IF NOT EXISTS idx_customers_station_id ON public.customers(station_id);
CREATE INDEX IF NOT EXISTS idx_customers_service_area ON public.customers(service_area);
CREATE INDEX IF NOT EXISTS idx_customers_status ON public.customers(status);
CREATE INDEX IF NOT EXISTS idx_customers_full_name ON public.customers(full_name);

CREATE INDEX IF NOT EXISTS idx_orders_customer_id ON public.orders(customer_id);
CREATE INDEX IF NOT EXISTS idx_orders_station_date ON public.orders(station_id, order_date DESC);
CREATE INDEX IF NOT EXISTS idx_orders_status ON public.orders(order_status);
CREATE INDEX IF NOT EXISTS idx_orders_fulfilment ON public.orders(fulfilment_type);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON public.order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_product_id ON public.order_items(product_id);

CREATE INDEX IF NOT EXISTS idx_drivers_profile_id ON public.drivers(profile_id);
CREATE INDEX IF NOT EXISTS idx_drivers_station_id ON public.drivers(station_id);

CREATE INDEX IF NOT EXISTS idx_deliveries_station_date ON public.deliveries(station_id, scheduled_date DESC);
CREATE INDEX IF NOT EXISTS idx_deliveries_driver_status ON public.deliveries(driver_id, delivery_status);
CREATE INDEX IF NOT EXISTS idx_deliveries_order_id ON public.deliveries(order_id);

CREATE INDEX IF NOT EXISTS idx_container_tx_customer_date ON public.container_transactions(customer_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_container_tx_station_date ON public.container_transactions(station_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_container_tx_order_id ON public.container_transactions(order_id);
CREATE INDEX IF NOT EXISTS idx_container_tx_type ON public.container_transactions(transaction_type);

CREATE INDEX IF NOT EXISTS idx_sales_tx_station_date ON public.sales_transactions(station_id, transaction_date DESC);
CREATE INDEX IF NOT EXISTS idx_sales_tx_customer_id ON public.sales_transactions(customer_id);
CREATE INDEX IF NOT EXISTS idx_sales_tx_payment_status ON public.sales_transactions(payment_status);

CREATE INDEX IF NOT EXISTS idx_payment_records_sales_tx ON public.payment_records(sales_transaction_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON public.audit_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_table_record ON public.audit_logs(table_name, record_id);

-- ============================================================================
-- DERIVED VIEW: CUSTOMER CONTAINER & DEPOSIT BALANCES (security_invoker = true)
-- ============================================================================
CREATE OR REPLACE VIEW public.customer_container_balances
WITH (security_invoker = true) AS
SELECT
    c.id AS customer_id,
    c.customer_code,
    c.full_name,
    c.contact_number,
    c.address,
    c.service_area,
    c.customer_type,
    c.status,
    c.station_id,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Issued' THEN ct.quantity ELSE 0 END), 0)::INTEGER AS total_issued,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Returned' THEN ct.quantity ELSE 0 END), 0)::INTEGER AS total_returned,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Lost/Damaged' THEN ct.quantity ELSE 0 END), 0)::INTEGER AS total_lost_damaged,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Adjustment' THEN ct.balance_effect ELSE 0 END), 0)::INTEGER AS total_adjustments,
    COALESCE(SUM(ct.balance_effect), 0)::INTEGER AS outstanding_containers,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Deposit Received' THEN ct.deposit_amount ELSE 0 END), 0)::NUMERIC(12, 2) AS total_deposits_received,
    COALESCE(SUM(CASE WHEN ct.transaction_type = 'Deposit Refunded' THEN ct.deposit_amount ELSE 0 END), 0)::NUMERIC(12, 2) AS total_deposits_refunded,
    COALESCE(SUM(ct.deposit_effect), 0)::NUMERIC(12, 2) AS net_deposit_balance,
    MAX(ct.transaction_date) AS last_transaction_date
FROM public.customers c
LEFT JOIN public.container_transactions ct ON ct.customer_id = c.id
GROUP BY
    c.id, c.customer_code, c.full_name, c.contact_number,
    c.address, c.service_area, c.customer_type, c.status, c.station_id;

-- ============================================================================
-- INITIAL DEFAULT SETTINGS & BASE PRODUCTS
-- ============================================================================
INSERT INTO public.system_settings (setting_key, setting_value, description)
VALUES
    (
        'container_deposit_policy',
        '{"require_deposit_by_default": false, "default_deposit_per_gallon": 150.00, "allow_deposit_waiver": true, "deposit_required_for_new_customers": false}'::jsonb,
        'Configurable policy for reusable gallon container security deposits.'
    ),
    (
        'business_info',
        '{"business_name": "AquaTrack Water Refilling", "currency": "PHP", "currency_symbol": "₱", "receipt_footer": "Thank you for choosing clean, safe drinking water!"}'::jsonb,
        'General business branding and receipt configuration.'
    ),
    (
        'operational_thresholds',
        '{"max_unreturned_days_warning": 14, "high_outstanding_containers_threshold": 10}'::jsonb,
        'Operational exception alert thresholds for BI monitoring.'
    )
ON CONFLICT (setting_key) DO NOTHING;
