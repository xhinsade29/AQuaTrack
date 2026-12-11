-- ============================================================================
-- AquaTrack: Multi-Station Water Refilling MIS
-- Phase 1: Optional Demo Seed Data (database/seed-data.sql)
-- Safe to run multiple times; user-dependent demo transactions are seeded
-- automatically if at least one profile exists in public.profiles.
-- ============================================================================

-- 1. STATIONS
INSERT INTO public.stations (station_code, station_name, address, contact_number, status)
VALUES
    ('STN-001', 'AquaTrack North Main', '124 Rizal Avenue, Brgy. San Jose', '0917-555-0101', 'active'),
    ('STN-002', 'AquaTrack South Hub', '88 Mabini Street, Poblacion South', '0917-555-0102', 'active'),
    ('STN-003', 'AquaTrack East Express', '45 Quezon Blvd., Villa Verde', '0917-555-0103', 'active')
ON CONFLICT (station_code) DO NOTHING;

-- 2. PRODUCTS
INSERT INTO public.products (product_name, description, unit_price, requires_container, is_active)
VALUES
    ('5-Gallon Purified Refill', '21-stage reverse osmosis purified drinking water refill (5 gal)', 30.00, true, true),
    ('5-Gallon Alkaline Refill', 'Mineralized alkaline pH 8.5+ drinking water refill (5 gal)', 45.00, true, true),
    ('5-Gallon Mineral Refill', 'Clean filtered mineral drinking water refill (5 gal)', 35.00, true, true),
    ('New 5-Gallon Slim Container', 'Food-grade polycarbonate 5-gallon slim container with faucet', 220.00, false, true),
    ('New 5-Gallon Round Container', 'Food-grade polycarbonate 5-gallon round dispenser container', 200.00, false, true),
    ('Dispenser Sanitization Service', 'Hot & cold water dispenser deep-cleaning service', 150.00, false, true)
ON CONFLICT (product_name) DO NOTHING;

-- 3. SAMPLE CUSTOMERS (linked to stations)
DO $$
DECLARE
    v_stn1 UUID;
    v_stn2 UUID;
    v_stn3 UUID;
BEGIN
    SELECT id INTO v_stn1 FROM public.stations WHERE station_code = 'STN-001' LIMIT 1;
    SELECT id INTO v_stn2 FROM public.stations WHERE station_code = 'STN-002' LIMIT 1;
    SELECT id INTO v_stn3 FROM public.stations WHERE station_code = 'STN-003' LIMIT 1;

    IF NOT EXISTS (SELECT 1 FROM public.customers WHERE customer_code = 'CUST-0001') THEN
        INSERT INTO public.customers (customer_code, full_name, contact_number, address, service_area, customer_type, status, station_id)
        VALUES
            ('CUST-0001', 'Maria Clara Santos', '0918-234-5601', '14 Acacia St., Brgy. San Jose', 'Brgy. San Jose', 'Residential', 'Active', v_stn1),
            ('CUST-0002', 'Apex Tech Solutions Inc.', '0917-889-1122', 'Suite 302 Metro Plaza, Brgy. San Jose', 'Metro Business Park', 'Commercial', 'Active', v_stn1),
            ('CUST-0003', 'Juan Dela Cruz', '0920-441-7788', '72 Sampaguita Rd., Poblacion South', 'Poblacion South', 'Residential', 'Active', v_stn2),
            ('CUST-0004', 'Kape & Tinapay Bistro', '0917-332-9900', '9 National Highway, Poblacion South', 'Poblacion South', 'Commercial', 'Active', v_stn2),
            ('CUST-0005', 'Elena Bautista', '0998-712-3344', 'Block 5 Lot 12, Villa Verde', 'Villa Verde', 'Residential', 'Active', v_stn3),
            ('CUST-0006', 'Sunrise Medical Clinic', '0919-555-8811', '210 Quezon Blvd., Villa Verde', 'Villa Verde', 'Commercial', 'Active', v_stn3);
    END IF;

    -- Default active drivers per station (work even before staff accounts are added)
    IF NOT EXISTS (SELECT 1 FROM public.drivers LIMIT 1) THEN
        INSERT INTO public.drivers (station_id, driver_name, contact_number, status)
        VALUES
            (v_stn1, 'Ramon Villanueva', '0917-600-1122', 'Active'),
            (v_stn2, 'Carlo Mendoza', '0917-600-3344', 'Active'),
            (v_stn3, 'Jerome Navarro', '0917-600-5566', 'Active');
    END IF;
END $$;

-- 4. SAMPLE OPERATIONAL RECORDS (only runs if at least one authenticated profile exists)
DO $$
DECLARE
    v_actor UUID;
    v_stn1 UUID;
    v_stn2 UUID;
    v_cust1 UUID;
    v_cust2 UUID;
    v_cust3 UUID;
    v_prod_purified UUID;
    v_prod_alkaline UUID;
    v_ord1 UUID;
    v_ord2 UUID;
    v_ord3 UUID;
    v_sale1 UUID;
    v_driver1 UUID;
BEGIN
    SELECT id INTO v_actor FROM public.profiles WHERE is_active = true ORDER BY created_at ASC LIMIT 1;
    IF v_actor IS NULL THEN
        RAISE NOTICE 'No active profiles found yet. Stations, products, and customers were seeded. Create a user via Supabase Auth first, then re-run seed-data.sql if you want sample orders/sales.';
        RETURN;
    END IF;

    -- Skip if sample orders already exist
    IF EXISTS (SELECT 1 FROM public.orders WHERE idempotency_key = 'SEED-ORD-001') THEN
        RETURN;
    END IF;

    SELECT id INTO v_stn1 FROM public.stations WHERE station_code = 'STN-001' LIMIT 1;
    SELECT id INTO v_stn2 FROM public.stations WHERE station_code = 'STN-002' LIMIT 1;
    SELECT id INTO v_cust1 FROM public.customers WHERE customer_code = 'CUST-0001' LIMIT 1;
    SELECT id INTO v_cust2 FROM public.customers WHERE customer_code = 'CUST-0002' LIMIT 1;
    SELECT id INTO v_cust3 FROM public.customers WHERE customer_code = 'CUST-0003' LIMIT 1;
    SELECT id INTO v_prod_purified FROM public.products WHERE product_name = '5-Gallon Purified Refill' LIMIT 1;
    SELECT id INTO v_prod_alkaline FROM public.products WHERE product_name = '5-Gallon Alkaline Refill' LIMIT 1;

    SELECT id INTO v_driver1 FROM public.drivers WHERE station_id = v_stn1 LIMIT 1;

    -- Sample Order 1: Completed Pickup + Paid + Container Issued
    INSERT INTO public.orders (customer_id, station_id, order_date, order_source, fulfilment_type, order_status, subtotal, discount, total_amount, remarks, idempotency_key, created_by)
    VALUES (v_cust1, v_stn1, now() - interval '2 hours', 'Walk-in', 'Pickup', 'Completed', 150.00, 0, 150.00, 'Regular weekly refill', 'SEED-ORD-001', v_actor)
    RETURNING id INTO v_ord1;

    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
    VALUES (v_ord1, v_prod_purified, 5, 30.00);

    INSERT INTO public.sales_transactions (order_id, customer_id, station_id, cashier_id, subtotal, discount, total_amount, amount_paid, payment_method, payment_status, transaction_date)
    VALUES (v_ord1, v_cust1, v_stn1, v_actor, 150.00, 0, 150.00, 150.00, 'Cash', 'Paid', now() - interval '2 hours')
    RETURNING id INTO v_sale1;

    INSERT INTO public.payment_records (sales_transaction_id, record_type, amount, payment_method, recorded_by)
    VALUES (v_sale1, 'Payment', 150.00, 'Cash', v_actor);

    INSERT INTO public.container_transactions (customer_id, order_id, station_id, transaction_type, quantity, balance_effect, deposit_amount, deposit_effect, recorded_by, remarks)
    VALUES
        (v_cust1, v_ord1, v_stn1, 'Issued', 5, 5, 0, 0, v_actor, '5 gallons issued on pickup'),
        (v_cust1, v_ord1, v_stn1, 'Returned', 3, -3, 0, 0, v_actor, '3 empty gallons returned');

    -- Sample Order 2: Commercial Delivery Assigned
    INSERT INTO public.orders (customer_id, station_id, order_date, order_source, fulfilment_type, order_status, subtotal, discount, total_amount, remarks, idempotency_key, created_by)
    VALUES (v_cust2, v_stn1, now() - interval '1 hour', 'Phone', 'Delivery', 'Assigned for Delivery', 450.00, 0, 450.00, 'Deliver to 3rd floor reception', 'SEED-ORD-002', v_actor)
    RETURNING id INTO v_ord2;

    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
    VALUES (v_ord2, v_prod_alkaline, 10, 45.00);

    INSERT INTO public.deliveries (order_id, station_id, driver_id, scheduled_date, service_area, delivery_status, containers_to_deliver, remarks)
    VALUES (v_ord2, v_stn1, v_driver1, CURRENT_DATE, 'Metro Business Park', 'Assigned', 10, 'Call guard on arrival');

    INSERT INTO public.container_transactions (customer_id, order_id, station_id, transaction_type, quantity, balance_effect, deposit_amount, deposit_effect, recorded_by, remarks)
    VALUES
        (v_cust2, NULL, v_stn1, 'Issued', 8, 8, 0, 0, v_actor, 'Initial commercial dispenser gallons'),
        (v_cust2, NULL, v_stn1, 'Deposit Received', 0, 0, 1200.00, 1200.00, v_actor, 'Commercial account gallon deposit');

    -- Sample Order 3: Pending Delivery at South Hub
    INSERT INTO public.orders (customer_id, station_id, order_date, order_source, fulfilment_type, order_status, subtotal, discount, total_amount, remarks, idempotency_key, created_by)
    VALUES (v_cust3, v_stn2, now() - interval '30 minutes', 'Text', 'Delivery', 'Pending', 90.00, 0, 90.00, 'Afternoon delivery requested', 'SEED-ORD-003', v_actor)
    RETURNING id INTO v_ord3;

    INSERT INTO public.order_items (order_id, product_id, quantity, unit_price)
    VALUES (v_ord3, v_prod_purified, 3, 30.00);

    INSERT INTO public.deliveries (order_id, station_id, scheduled_date, service_area, delivery_status, containers_to_deliver, remarks)
    VALUES (v_ord3, v_stn2, CURRENT_DATE, 'Poblacion South', 'Pending Assignment', 3, 'Afternoon batch');
END $$;
