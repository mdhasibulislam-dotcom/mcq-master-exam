import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0';
/* CORS headers inlined so this function deploys as a single file (dashboard editor or CLI). */
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});
async function sha256(value: string) {
  const bytes = new TextEncoder().encode(value || 'unknown');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map(x => x.toString(16).padStart(2, '0')).join('');
}
Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL')!;
    /* The dashboard forbids custom secrets starting with SUPABASE_, so
       SUPABASE_PUBLISHABLE_KEY cannot be set there — only the legacy
       SUPABASE_ANON_KEY default secret exists. The browser client sends the
       publishable key as the apikey header, so accept either public key. */
    const publishableKey = Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || publishableKey;
    const allowedKeys = [publishableKey, anonKey].filter(Boolean);
    const suppliedPublicKey = req.headers.get('apikey') || '';
    if (!allowedKeys.length || !allowedKeys.includes(suppliedPublicKey)) return json({ error: 'Unauthorized' }, 401);
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
    if (!url || !anonKey || !serviceKey) return json({ error: 'Server configuration missing' }, 500);
    const { identifier, password } = await req.json();
    const raw = String(identifier || '').trim();
    if (!raw || typeof password !== 'string' || password.length < 1 || raw.length > 254) {
      return json({ error: 'Email, username/phone এবং password দিতে হবে।' }, 400);
    }
    const ip = req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
    const ipHash = await sha256(ip);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    await admin.from('login_attempts').delete().lt('created_at', new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString());
    /* Rate limit শুধু ব্যর্থ চেষ্টা গোনে — সফল login গোনা হয় না, তাই shared WiFi-তে
       ১২টা সফল login-এর পর কেউ আটকে যাবে না। ব্যর্থ হলে row insert হয়, সফল হলে মুছে যায়। */
    const { count } = await admin.from('login_attempts').select('id', { count: 'exact', head: true })
      .eq('ip_hash', ipHash).gte('created_at', new Date(Date.now() - 15 * 60 * 1000).toISOString());
    if ((count || 0) > 12) return json({ error: 'অনেকবার Login চেষ্টা হয়েছে। ১৫ মিনিট পরে আবার চেষ্টা করো।' }, 429);
    // Identifier resolution happens only on the server. The email address is never returned to the browser.
    let email = raw.toLowerCase();
    if (!raw.includes('@')) {
      let query = admin.from('profiles').select('email').limit(1);
      if (/^01[3-9]\d{8}$/.test(raw)) query = query.eq('phone', raw);
      else query = query.eq('username', raw.toLowerCase());
      const { data, error } = await query.maybeSingle();
      if (error || !data?.email) {
        await admin.from('login_attempts').insert({ ip_hash: ipHash });
        return json({ error: 'তথ্য অথবা পাসওয়ার্ড সঠিক নয়।' }, 401);
      }
      email = data.email;
    }
    const publicClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await publicClient.auth.signInWithPassword({ email, password });
    if (error || !data.session) {
      await admin.from('login_attempts').insert({ ip_hash: ipHash });
      return json({ error: 'তথ্য অথবা পাসওয়ার্ড সঠিক নয়।' }, 401);
    }
    // সফল login: এই IP-র আগের ব্যর্থ চেষ্টার রেকর্ড মুছে যায়।
    await admin.from('login_attempts').delete().eq('ip_hash', ipHash);
    return json({ session: data.session });
  } catch (_error) {
    return json({ error: 'Login service-এ সমস্যা হয়েছে। পরে আবার চেষ্টা করো।' }, 500);
  }
});
