// ============================================================================
// AquaTrack: Supabase Client v2 Configuration (assets/js/supabase-config.js)
// Security Note: NEVER put your Supabase service_role key in frontend code.
// Only use your Supabase Project URL and public anon/publishable key.
// ============================================================================

const DEFAULT_SUPABASE_URL = 'YOUR_SUPABASE_URL';
const DEFAULT_SUPABASE_ANON_KEY = 'YOUR_SUPABASE_ANON_KEY';

const STORAGE_URL_KEY = 'aquatrack_supabase_url';
const STORAGE_ANON_KEY = 'aquatrack_supabase_anon_key';

let _supabaseClient = null;

export function getSupabaseConfig() {
    const savedUrl = localStorage.getItem(STORAGE_URL_KEY);
    const savedKey = localStorage.getItem(STORAGE_ANON_KEY);

    const url = (savedUrl && savedUrl.trim()) || DEFAULT_SUPABASE_URL;
    const anonKey = (savedKey && savedKey.trim()) || DEFAULT_SUPABASE_ANON_KEY;

    return { url, anonKey };
}

export function isSupabaseConfigured() {
    const { url, anonKey } = getSupabaseConfig();
    const validUrl = url && !url.includes('YOUR_SUPABASE_URL') && /^https?:\/\//i.test(url);
    const validKey = anonKey && !anonKey.includes('YOUR_SUPABASE_ANON_KEY') && anonKey.length > 20;
    return Boolean(validUrl && validKey);
}

export function saveSupabaseConfig(url, anonKey) {
    if (!url || !anonKey) {
        throw new Error('Both Supabase Project URL and Anon/Publishable Key are required.');
    }
    localStorage.setItem(STORAGE_URL_KEY, url.trim().replace(/\/+$/, ''));
    localStorage.setItem(STORAGE_ANON_KEY, anonKey.trim());
    _supabaseClient = null;
}

export function clearSupabaseConfig() {
    localStorage.removeItem(STORAGE_URL_KEY);
    localStorage.removeItem(STORAGE_ANON_KEY);
    _supabaseClient = null;
}

export function getSupabaseClient() {
    if (_supabaseClient) return _supabaseClient;

    if (!window.supabase || typeof window.supabase.createClient !== 'function') {
        throw new Error('Supabase JS Client v2 library failed to load. Check internet connection or CDN script.');
    }

    if (!isSupabaseConfigured()) {
        throw new Error('Supabase is not configured yet. Please enter your Supabase Project URL and Anon Key.');
    }

    const { url, anonKey } = getSupabaseConfig();
    _supabaseClient = window.supabase.createClient(url, anonKey, {
        auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true
        }
    });

    return _supabaseClient;
}
