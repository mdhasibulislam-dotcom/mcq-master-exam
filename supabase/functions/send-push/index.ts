import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.58.0';
import webPush from 'npm:web-push@3.6.7';
/* CORS headers inlined so this function deploys as a single file (dashboard editor or CLI). */
const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { ...corsHeaders, 'Content-Type': 'application/json' },
});

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  try {
    const url = Deno.env.get('SUPABASE_URL') || '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || Deno.env.get('SUPABASE_PUBLISHABLE_KEY') || '';
    const vapidPublic = Deno.env.get('VAPID_PUBLIC_KEY') || '';
    const vapidPrivate = Deno.env.get('VAPID_PRIVATE_KEY') || '';
    /* VAPID subject: env secret থেকে নেওয়া হয়; না থাকলে সাইটের URL (কোনো personal ইমেইল নয়)। */
    const vapidSubject = Deno.env.get('VAPID_SUBJECT') || 'https://mdhasibulislam-dotcom.github.io/mcq-master-exam/';
    if (!url || !serviceKey || !vapidPublic || !vapidPrivate) {
      return json({ error: 'Server configuration missing' }, 500);
    }

    // Caller must be a signed-in admin.
    const authHeader = req.headers.get('Authorization') || '';
    const userClient = createClient(url, anonKey, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { headers: { Authorization: authHeader } },
    });
    const { data: { user } } = await userClient.auth.getUser();
    if (!user) return json({ error: 'লগইন করা নেই।' }, 401);
    const admin = createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data: profile } = await admin.from('profiles').select('role').eq('id', user.id).maybeSingle();
    if (profile?.role !== 'admin') return json({ error: 'শুধু Admin নোটিফিকেশন পাঠাতে পারবে।' }, 403);

    const { title, body, url: link, user_id } = await req.json();
    const t = String(title || '').trim(), b = String(body || '').trim();
    if (!t || !b) return json({ error: 'শিরোনাম ও মেসেজ দুটোই দিতে হবে।' }, 400);

    let query = admin.from('push_subscriptions').select('id,endpoint,p256dh,auth');
    if (user_id) query = query.eq('user_id', String(user_id));
    const { data: subs, error } = await query;
    if (error) return json({ error: error.message }, 500);
    if (!subs || !subs.length) return json({ sent: 0, failed: 0, total: 0 });

    webPush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
    const payload = JSON.stringify({ title: t, body: b, url: link || undefined });
    /* একে একে না পাঠিয়ে ১০টা করে batch-এ পাঠানো হয় — subscriber বেশি হলেও timeout হবে না। */
    const CONCURRENCY = 10;
    let sent = 0, failed = 0;
    for (let i = 0; i < subs.length; i += CONCURRENCY) {
      const chunk = subs.slice(i, i + CONCURRENCY);
      const results = await Promise.allSettled(chunk.map(async (s) => {
        try {
          await webPush.sendNotification(
            { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
            payload
          );
        } catch (e) {
          const code = (e as { statusCode?: number })?.statusCode;
          if (code === 404 || code === 410) {
            await admin.from('push_subscriptions').delete().eq('id', s.id);
          }
          throw e;
        }
      }));
      for (const r of results) { if (r.status === 'fulfilled') sent++; else failed++; }
    }
    return json({ sent, failed, total: subs.length });
  } catch (_error) {
    return json({ error: 'নোটিফিকেশন পাঠাতে সমস্যা হয়েছে। পরে আবার চেষ্টা করো।' }, 500);
  }
});
