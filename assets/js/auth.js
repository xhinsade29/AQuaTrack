// ============================================================================
// AquaTrack: Authentication, Session & Role Guard (assets/js/auth.js)
// ============================================================================

import { getSupabaseClient, isSupabaseConfigured } from './supabase-config.js';
import { getBasePath, setCurrencySymbol, showToast } from './utilities.js';

export const ROLE_LABELS = {
    owner: 'Business Owner / Admin',
    manager: 'Station Manager',
    cashier: 'Cashier / Order Encoder',
    driver: 'Delivery Personnel'
};

export function getDefaultHomeForRole(role) {
    const base = getBasePath();
    if (role === 'driver') {
        return `${base}pages/deliveries.html`;
    }
    return `${base}dashboard.html`;
}

export async function signInWithEmail(email, password) {
    const supabase = getSupabaseClient();
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
    const { data, error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw error;

    const profile = await fetchCurrentProfile(supabase, data.user.id);
    if (!profile.is_active) {
        await supabase.auth.signOut();
        throw new Error('Your account is currently inactive. Please contact your Business Owner.');
    }

    return { user: data.user, profile };
}

export async function signUpAccount(fullName, email, password) {
    const supabase = getSupabaseClient();
    const { data, error } = await supabase.auth.signUp({
        email,
        password,
        options: {
            data: { full_name: fullName }
        }
    });
    if (error) throw error;
    return data;
}

export async function signOut() {
    if (isSupabaseConfigured()) {
        const supabase = getSupabaseClient();
        await supabase.auth.signOut();
    }
    window.location.href = `${getBasePath()}login.html`;
}

export async function fetchCurrentProfile(supabase, userId) {
    const { data: profile, error } = await supabase
        .from('profiles')
        .select('id, full_name, email, role, station_id, is_active, created_at')
        .eq('id', userId)
        .single();

    if (error || !profile) {
        throw new Error('User profile not found. Ensure database triggers/profiles are configured.');
    }

    let effectiveStationId = profile.station_id;
    let stationName = null;

    if (!effectiveStationId && profile.role !== 'owner') {
        const { data: mgrStn } = await supabase
            .from('stations')
            .select('id, station_name')
            .eq('manager_id', userId)
            .limit(1)
            .maybeSingle();

        if (mgrStn) {
            effectiveStationId = mgrStn.id;
            stationName = mgrStn.station_name;
        } else {
            const { data: smRow } = await supabase
                .from('station_managers')
                .select('station_id, stations ( id, station_name )')
                .eq('profile_id', userId)
                .limit(1)
                .maybeSingle();
            if (smRow?.stations) {
                effectiveStationId = smRow.stations.id;
                stationName = smRow.stations.station_name;
            }
        }
    } else if (effectiveStationId) {
        const { data: stn } = await supabase
            .from('stations')
            .select('id, station_name, station_code')
            .eq('id', effectiveStationId)
            .maybeSingle();
        if (stn) stationName = stn.station_name;
    }

    return { ...profile, station_id: effectiveStationId, station_name: stationName };
}

export async function loadSystemSettings(supabase) {
    const { data, error } = await supabase
        .from('system_settings')
        .select('setting_key, setting_value');

    if (error || !data) return {};

    const settings = {};
    for (const row of data) {
        settings[row.setting_key] = row.setting_value;
    }

    if (settings.business_info?.currency_symbol) {
        setCurrencySymbol(settings.business_info.currency_symbol);
    }
    return settings;
}

export async function fetchAccessibleStations(supabase) {
    const { data, error } = await supabase
        .from('stations')
        .select('id, station_code, station_name, address, contact_number, manager_id, status')
        .order('station_name', { ascending: true });

    if (error) throw error;
    return data || [];
}

/**
 * Protects a page: verifies configuration, active session, active profile,
 * and role authorization. Redirects if unauthorized.
 */
export async function requireAuth(allowedRoles = ['owner', 'manager', 'cashier', 'driver']) {
    const base = getBasePath();

    if (!isSupabaseConfigured()) {
        window.location.href = `${base}login.html`;
        return null;
    }

    const supabase = getSupabaseClient();
    const { data: { session }, error: sessionError } = await supabase.auth.getSession();

    if (sessionError || !session) {
        window.location.href = `${base}login.html`;
        return null;
    }

    let profile;
    try {
        profile = await fetchCurrentProfile(supabase, session.user.id);
    } catch (err) {
        console.error(err);
        await supabase.auth.signOut();
        window.location.href = `${base}login.html`;
        return null;
    }

    if (!profile.is_active) {
        await supabase.auth.signOut();
        alert('Your account has been deactivated. Contact your Business Owner.');
        window.location.href = `${base}login.html`;
        return null;
    }

    if (allowedRoles.length > 0 && !allowedRoles.includes(profile.role)) {
        showToast('Access Restricted', 'You do not have permission to view that page.', 'warning');
        window.location.href = getDefaultHomeForRole(profile.role);
        return null;
    }

    const settings = await loadSystemSettings(supabase);

    return { supabase, session, user: session.user, profile, settings };
}
