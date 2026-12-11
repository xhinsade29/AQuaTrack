import fs from 'node:fs';
import path from 'node:path';

const url = (
    process.env.SUPABASE_URL ||
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.VITE_SUPABASE_URL ||
    ''
).trim();

const anonKey = (
    process.env.SUPABASE_ANON_KEY ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
).trim();

if (!url || !anonKey) {
    console.error('Missing environment variables: SUPABASE_URL and SUPABASE_ANON_KEY (or NEXT_PUBLIC_SUPABASE_*).');
    process.exit(1);
}

const configPath = path.resolve('assets/js/supabase-config.js');
let content = fs.readFileSync(configPath, 'utf8');

content = content
    .replace(/const DEFAULT_SUPABASE_URL = '.*?';/, `const DEFAULT_SUPABASE_URL = '${url.replace(/'/g, "\\'")}';`)
    .replace(/const DEFAULT_SUPABASE_ANON_KEY = '.*?';/, `const DEFAULT_SUPABASE_ANON_KEY = '${anonKey.replace(/'/g, "\\'")}';`);

fs.writeFileSync(configPath, content, 'utf8');
console.log('Injected Supabase environment variables into assets/js/supabase-config.js');
