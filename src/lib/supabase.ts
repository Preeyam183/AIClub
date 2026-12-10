import { createClient } from '@supabase/supabase-js';
import { readAuthRedirect } from './auth';

/**
 * A failed sign-in that just came back (expired email link, Google cancelled), read before the client
 * below looks at the address. AppContext explains it and removes it from the address bar.
 */
export const authRedirectProblem = typeof window !== 'undefined' ? readAuthRedirect(window.location.href) : null;

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY || import.meta.env.VITE_SUPABASE_ANON_KEY;
export const supabase = url && key && !url.includes('your-project') && !key.startsWith('your-')
  ? createClient(url, key)
  : null;
export const isDemo = !supabase;
