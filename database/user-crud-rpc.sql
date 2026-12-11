-- ============================================================================
-- AquaTrack: Database-Managed Staff User CRUD RPCs (Owner Only)
-- Allows Create, Update (including email/password/role/station), and Delete
-- directly from Users & Roles without relying on client auth.signUp() or
-- manual Supabase Auth Dashboard creation.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Confirm any previously unconfirmed users so they can log in immediately
UPDATE auth.users
SET email_confirmed_at = COALESCE(email_confirmed_at, now()),
    raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('email_verified', true)
WHERE email_confirmed_at IS NULL;

-- 1. CREATE STAFF USER
CREATE OR REPLACE FUNCTION public.admin_create_staff_user(
    p_full_name TEXT,
    p_email TEXT,
    p_password TEXT,
    p_role TEXT DEFAULT 'cashier',
    p_station_id UUID DEFAULT NULL,
    p_is_active BOOLEAN DEFAULT true
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
    v_user_id UUID := gen_random_uuid();
    v_email TEXT := LOWER(TRIM(p_email));
    v_name TEXT := TRIM(p_full_name);
    v_effective_station UUID;
    v_profile public.profiles;
BEGIN
    IF NOT public.is_owner() THEN
        RAISE EXCEPTION 'Unauthorized: only Business Owners can create staff accounts.';
    END IF;

    IF v_name = '' OR v_email = '' THEN
        RAISE EXCEPTION 'Validation error: full name and email are required.';
    END IF;

    IF COALESCE(LENGTH(p_password), 0) < 6 THEN
        RAISE EXCEPTION 'Validation error: password must be at least 6 characters.';
    END IF;

    IF p_role NOT IN ('owner', 'manager', 'cashier', 'driver') THEN
        RAISE EXCEPTION 'Validation error: invalid role %.', p_role;
    END IF;

    IF p_role <> 'owner' AND p_station_id IS NULL THEN
        RAISE EXCEPTION 'Validation error: Managers, Cashiers, and Drivers must be assigned to a station.';
    END IF;

    IF EXISTS (SELECT 1 FROM auth.users WHERE LOWER(email) = v_email)
       OR EXISTS (SELECT 1 FROM public.profiles WHERE LOWER(email) = v_email) THEN
        RAISE EXCEPTION 'A staff account with email % already exists.', v_email;
    END IF;

    v_effective_station := CASE WHEN p_role = 'owner' THEN NULL ELSE p_station_id END;

    INSERT INTO auth.users (
        instance_id,
        id,
        aud,
        role,
        email,
        encrypted_password,
        email_confirmed_at,
        raw_app_meta_data,
        raw_user_meta_data,
        created_at,
        updated_at,
        confirmation_token,
        email_change,
        email_change_token_new,
        recovery_token,
        is_sso_user,
        is_anonymous,
        banned_until
    )
    VALUES (
        '00000000-0000-0000-0000-000000000000',
        v_user_id,
        'authenticated',
        'authenticated',
        v_email,
        crypt(p_password, gen_salt('bf')),
        now(),
        '{"provider":"email","providers":["email"]}'::jsonb,
        jsonb_build_object('full_name', v_name, 'email', v_email, 'email_verified', true, 'phone_verified', false),
        now(),
        now(),
        '',
        '',
        '',
        '',
        false,
        false,
        CASE WHEN p_is_active THEN NULL ELSE 'infinity'::timestamptz END
    );

    INSERT INTO auth.identities (
        id,
        user_id,
        provider_id,
        identity_data,
        provider,
        last_sign_in_at,
        created_at,
        updated_at
    )
    VALUES (
        gen_random_uuid(),
        v_user_id,
        v_user_id::TEXT,
        jsonb_build_object(
            'sub', v_user_id::TEXT,
            'email', v_email,
            'email_verified', true,
            'phone_verified', false
        ),
        'email',
        now(),
        now(),
        now()
    );

    -- handle_new_user() trigger inserts default profile; update to exact role & station
    INSERT INTO public.profiles (id, full_name, email, role, station_id, is_active)
    VALUES (v_user_id, v_name, v_email, p_role, v_effective_station, p_is_active)
    ON CONFLICT (id) DO UPDATE
    SET full_name = EXCLUDED.full_name,
        email = EXCLUDED.email,
        role = EXCLUDED.role,
        station_id = EXCLUDED.station_id,
        is_active = EXCLUDED.is_active
    RETURNING * INTO v_profile;

    PERFORM public.write_audit_log(
        'CREATE_USER',
        'profiles',
        v_user_id,
        'Created staff account ' || v_email || ' (' || p_role || ')'
    );

    RETURN v_profile;
END;
$$;

-- 2. UPDATE STAFF USER (supports name, email, optional password reset, role, station, status)
CREATE OR REPLACE FUNCTION public.admin_update_staff_user(
    p_user_id UUID,
    p_full_name TEXT,
    p_email TEXT,
    p_new_password TEXT DEFAULT NULL,
    p_role TEXT DEFAULT 'cashier',
    p_station_id UUID DEFAULT NULL,
    p_is_active BOOLEAN DEFAULT true
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, auth
AS $$
DECLARE
    v_email TEXT := LOWER(TRIM(p_email));
    v_name TEXT := TRIM(p_full_name);
    v_effective_station UUID;
    v_profile public.profiles;
BEGIN
    IF NOT public.is_owner() THEN
        RAISE EXCEPTION 'Unauthorized: only Business Owners can update staff accounts.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = p_user_id) THEN
        RAISE EXCEPTION 'User not found.';
    END IF;

    IF v_name = '' OR v_email = '' THEN
        RAISE EXCEPTION 'Validation error: full name and email are required.';
    END IF;

    IF p_role NOT IN ('owner', 'manager', 'cashier', 'driver') THEN
        RAISE EXCEPTION 'Validation error: invalid role %.', p_role;
    END IF;

    IF p_role <> 'owner' AND p_station_id IS NULL THEN
        RAISE EXCEPTION 'Validation error: Managers, Cashiers, and Drivers must be assigned to a station.';
    END IF;

    IF p_new_password IS NOT NULL AND TRIM(p_new_password) <> '' AND LENGTH(p_new_password) < 6 THEN
        RAISE EXCEPTION 'Validation error: new password must be at least 6 characters.';
    END IF;

    IF EXISTS (SELECT 1 FROM public.profiles WHERE LOWER(email) = v_email AND id <> p_user_id) THEN
        RAISE EXCEPTION 'Another account already uses email %.', v_email;
    END IF;

    v_effective_station := CASE WHEN p_role = 'owner' THEN NULL ELSE p_station_id END;

    UPDATE auth.users
    SET email = v_email,
        email_confirmed_at = COALESCE(email_confirmed_at, now()),
        encrypted_password = CASE
            WHEN p_new_password IS NOT NULL AND TRIM(p_new_password) <> ''
                THEN crypt(p_new_password, gen_salt('bf'))
            ELSE encrypted_password
        END,
        raw_user_meta_data = COALESCE(raw_user_meta_data, '{}'::jsonb) || jsonb_build_object('full_name', v_name),
        banned_until = CASE WHEN p_is_active THEN NULL ELSE 'infinity'::timestamptz END,
        updated_at = now()
    WHERE id = p_user_id;

    UPDATE auth.identities
    SET identity_data = COALESCE(identity_data, '{}'::jsonb) || jsonb_build_object('email', v_email),
        updated_at = now()
    WHERE user_id = p_user_id AND provider = 'email';

    UPDATE public.profiles
    SET full_name = v_name,
        email = v_email,
        role = p_role,
        station_id = v_effective_station,
        is_active = p_is_active
    WHERE id = p_user_id
    RETURNING * INTO v_profile;

    PERFORM public.write_audit_log(
        'UPDATE_USER',
        'profiles',
        p_user_id,
        'Updated staff account ' || v_email || ' (' || p_role || ', active=' || p_is_active || ')'
    );

    RETURN v_profile;
END;
$$;

-- 3. DELETE STAFF USER (hard-deletes if unused; safely deactivates if linked to transactions)
CREATE OR REPLACE FUNCTION public.admin_delete_staff_user(
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
    v_uid UUID := (SELECT auth.uid());
    v_target public.profiles;
    v_has_history BOOLEAN;
BEGIN
    IF NOT public.is_owner() THEN
        RAISE EXCEPTION 'Unauthorized: only Business Owners can delete staff accounts.';
    END IF;

    IF p_user_id = v_uid THEN
        RAISE EXCEPTION 'Action blocked: you cannot delete your own active Owner account.';
    END IF;

    SELECT * INTO v_target FROM public.profiles WHERE id = p_user_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'User not found.';
    END IF;

    SELECT (
        EXISTS (SELECT 1 FROM public.sales_transactions WHERE cashier_id = p_user_id)
        OR EXISTS (SELECT 1 FROM public.payment_records WHERE recorded_by = p_user_id)
        OR EXISTS (SELECT 1 FROM public.container_transactions WHERE recorded_by = p_user_id)
    ) INTO v_has_history;

    IF v_has_history THEN
        UPDATE public.profiles SET is_active = false WHERE id = p_user_id;
        UPDATE auth.users SET banned_until = 'infinity'::timestamptz WHERE id = p_user_id;

        PERFORM public.write_audit_log(
            'DEACTIVATE_USER',
            'profiles',
            p_user_id,
            'Deactivated staff account ' || v_target.email || ' (preserved historical transaction audit trail)'
        );

        RETURN jsonb_build_object(
            'outcome', 'deactivated',
            'message', 'User has historical sales/container transactions, so account was deactivated instead of deleted to preserve audit integrity.'
        );
    END IF;

    DELETE FROM public.drivers WHERE profile_id = p_user_id;
    DELETE FROM public.station_managers WHERE profile_id = p_user_id;
    UPDATE public.stations SET manager_id = NULL WHERE manager_id = p_user_id;
    DELETE FROM auth.users WHERE id = p_user_id;

    PERFORM public.write_audit_log(
        'DELETE_USER',
        'profiles',
        p_user_id,
        'Deleted staff account ' || v_target.email
    );

    RETURN jsonb_build_object(
        'outcome', 'deleted',
        'message', 'Staff account permanently deleted.'
    );
END;
$$;
