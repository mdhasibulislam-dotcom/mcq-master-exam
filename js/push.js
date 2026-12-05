/* MCQ Master — Web Push (student side). Service worker register, permission,
   subscribe with the VAPID public key, and save the subscription to Supabase.
   IIFE-তে মোড়ানো — student.js-এর সাথে top-level নাম ($id) না মেলার জন্য। */
(() => {
'use strict';
const VAPID_PUBLIC_KEY = 'BKPgqbsuE0FH1dA3LZU1o_l8Z7Tn2aLEvR0uC9Abt4FKAI2GTRUF-mHOpThe6n84xUNW7G7rkwVSBtRagThP1zo';

const say = (msg, kind) => { try { if (typeof toast === 'function') toast(msg, kind || ''); } catch (_) { /* toast না থাকলে চুপচাপ */ } };
const $id = id => document.getElementById(id);
const client = () => window.supabaseClient || (typeof supabase !== 'undefined' ? supabase : null);

function b64urlToUint8(v) {
  const pad = '='.repeat((4 - (v.length % 4)) % 4);
  const b64 = (v + pad).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(b64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}
function bufToB64url(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function status() {
  if (!('serviceWorker' in navigator) || !('PushManager' in window)) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    return sub ? 'on' : 'off';
  } catch (_) { return 'off'; }
}

async function refreshUI() {
  const btn = $id('pushToggle'), state = $id('pushState');
  if (!btn && !state) return;
  const st = await status();
  if (btn) {
    if (st === 'on') { btn.textContent = 'বন্ধ করো'; btn.disabled = false; }
    else if (st === 'off') { btn.textContent = 'চালু করো'; btn.disabled = false; }
    else if (st === 'denied') { btn.textContent = 'বন্ধ আছে'; btn.disabled = true; }
    else { btn.textContent = 'চলবে না'; btn.disabled = true; }
  }
  if (state) {
    if (st === 'on') state.textContent = 'নোটিফিকেশন চালু আছে — নতুন পরীক্ষা ও ঘোষণার খবর পাবে।';
    else if (st === 'off') state.textContent = 'নতুন পরীক্ষা ও ঘোষণার খবর পেতে নোটিফিকেশন চালু করো।';
    else if (st === 'denied') state.textContent = 'ব্রাউজার সেটিংস থেকে নোটিফিকেশনের অনুমতি বন্ধ আছে — সেখান থেকে চালু করতে হবে।';
    else state.textContent = 'এই ব্রাউজারে নোটিফিকেশন চলবে না।';
  }
}

async function enable() {
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return say('এই ব্রাউজারে নোটিফিকেশন চলবে না।', 'error');
    if (Notification.permission === 'denied') return say('ব্রাউজার সেটিংস থেকে নোটিফিকেশনের অনুমতি দাও।', 'error');
    const reg = await navigator.serviceWorker.register('sw.js');
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') return say('নোটিফিকেশনের অনুমতি দাওনি।', 'error');
    const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64urlToUint8(VAPID_PUBLIC_KEY) });
    const sb = client();
    if (!sb) throw new Error('Supabase client পাওয়া যায়নি।');
    const { data: { user } } = await sb.auth.getUser();
    if (!user) throw new Error('লগইন করা নেই।');
    const keys = sub.toJSON().keys || {};
    const { error } = await sb.from('push_subscriptions').upsert(
      { user_id: user.id, endpoint: sub.endpoint, p256dh: keys.p256dh, auth: keys.auth },
      { onConflict: 'endpoint' }
    );
    if (error) throw error;
    say('নোটিফিকেশন চালু হয়েছে।');
    await refreshUI();
  } catch (e) { say('নোটিফিকেশন চালু হয়নি: ' + (e && e.message ? e.message : 'অজানা সমস্যা'), 'error'); }
}

async function disable() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg ? await reg.pushManager.getSubscription() : null;
    if (sub) {
      const sb = client();
      if (sb) await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
      await sub.unsubscribe();
    }
    say('নোটিফিকেশন বন্ধ হয়েছে।');
    await refreshUI();
  } catch (e) { say('বন্ধ করতে সমস্যা হয়েছে: ' + (e && e.message ? e.message : 'অজানা সমস্যা'), 'error'); }
}

window.mcqPush = { enable, disable, status };

const toggleBtn = $id('pushToggle');
if (toggleBtn) {
  toggleBtn.addEventListener('click', async () => {
    const st = await status();
    if (st === 'on') await disable(); else await enable();
  });
  refreshUI();
}
})();
