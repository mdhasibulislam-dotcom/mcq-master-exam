/* MCQ Master authentication — email, username or phone via Supabase Edge Function; Google via OAuth */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const client = () => {
    if (window.supabaseConfigError) throw new Error(window.supabaseConfigError);
    if (!window.supabaseClient) throw new Error('Supabase Client তৈরি হয়নি।');
    return window.supabaseClient;
  };

  const loginForm = $('loginForm'), registerForm = $('registerForm'), message = $('authMessage');
  if (!loginForm || !registerForm || !message) return;

  function say(t, type = 'info') { message.textContent = t; message.className = `auth-message show ${type}`; }
  function clear() { message.textContent = ''; message.className = 'auth-message'; }

  function readable(e) {
    const m = e?.message || String(e);
    if (/invalid login credentials|invalid identifier/i.test(m)) return 'তথ্য অথবা পাসওয়ার্ড সঠিক নয়।';
    if (/email not confirmed/i.test(m)) return 'লগইনের আগে ইমেইল কনফার্ম করো।';
    if (/user already registered/i.test(m)) return 'এই ইমেইল দিয়ে আগে থেকেই অ্যাকাউন্ট আছে।';
    if (/username.*(already|unique)|duplicate key/i.test(m)) return 'এই Username আগে থেকেই ব্যবহৃত হচ্ছে।';
    if (/phone/i.test(m) && /duplicate|unique/i.test(m)) return 'এই ফোন নম্বর দিয়ে আগে থেকেই অ্যাকাউন্ট আছে।';
    if (/failed to fetch|networkerror|load failed/i.test(m)) return 'ইন্টারনেট অথবা Supabase connection পরীক্ষা করো।';
    return m;
  }

  function switchView(view) {
    const reg = view === 'register';
    loginForm.classList.toggle('is-hidden', reg);
    registerForm.classList.toggle('is-hidden', !reg);
    $('authTitle').textContent = reg ? 'নতুন অ্যাকাউন্ট তৈরি করো' : 'আবার স্বাগতম!';
    $('authSubtitle').textContent = reg ? 'তোমার তথ্য দিয়ে Student Account তৈরি করো।' : 'ইমেইল, Username অথবা ফোন নম্বর দিয়ে লগইন করো।';
    document.querySelectorAll('.auth-tab').forEach(t => {
      const a = t.dataset.view === view;
      t.classList.toggle('active', a);
      t.setAttribute('aria-selected', String(a));
    });
    clear();
  }
  document.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', () => switchView(el.dataset.view)));
  document.querySelectorAll('[data-switch]').forEach(el => el.addEventListener('click', () => switchView(el.dataset.switch)));

  document.querySelectorAll('.password-toggle').forEach(btn => btn.addEventListener('click', () => {
    const input = $(btn.dataset.target);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.textContent = show ? 'লুকাও' : 'দেখাও';
  }));

  const remember = $('rememberMe');
  if (remember) {
    remember.checked = Boolean(window.getAuthPersistence?.());
    remember.addEventListener('change', () => window.setAuthPersistence?.(remember.checked));
  }

  function loading(form, on, label) {
    const b = form.querySelector('button[type="submit"]');
    b.disabled = on;
    b.dataset.original ||= label;
    b.textContent = on ? 'অপেক্ষা করো…' : label;
  }

  async function redirectByRole(userId) {
    const { data: profile, error } = await client().from('profiles').select('role').eq('id', userId).maybeSingle();
    if (error) throw error;
    if (!profile) throw new Error('Profile পাওয়া যায়নি। Database migration চালানো হয়েছে কি না দেখো।');
    location.replace(profile.role === 'admin' ? 'admin.html' : 'student.html');
  }

  /* Google sign-in — Supabase OAuth; the page-load session check below redirects by role. */
  $('googleBtn')?.addEventListener('click', async () => {
    try {
      clear();
      const base = location.origin + location.pathname.replace(/[^/]*$/, '');
      const { error } = await client().auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: base + 'index.html' }
      });
      if (error) throw error;
    } catch (e) { console.error('Google login error', e); say(readable(e), 'error'); }
  });

  $('forgotBtn')?.addEventListener('click', async () => {
    const identifier = $('loginEmail').value.trim();
    if (!identifier || !identifier.includes('@')) return say('Password reset করতে ইমেইল অ্যাড্রেস লিখতে হবে।', 'error');
    try {
      const base = location.origin + location.pathname.replace(/[^/]*$/, '');
      const { error } = await client().auth.resetPasswordForEmail(identifier, { redirectTo: base + 'reset.html' });
      if (error) throw error;
      say('Password reset link পাঠানো হয়েছে। Inbox ও Spam folder দেখো।', 'success');
    } catch (e) { say(readable(e), 'error'); }
  });

  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    clear();
    loading(loginForm, true, 'লগইন করো');
    try {
      const c = client(), identifier = $('loginEmail').value.trim(), password = $('loginPassword').value;
      const keep = Boolean(remember?.checked);
      window.setAuthPersistence?.(keep);
      await c.auth.signOut({ scope: 'local' });
      let userId;
      if (identifier.includes('@')) {
        /* Direct email login — works even before the login-with-identifier Edge Function is deployed. */
        const { data, error } = await c.auth.signInWithPassword({ email: identifier, password });
        if (error) throw error;
        userId = data.user.id;
      } else {
        const { data, error } = await c.functions.invoke('login-with-identifier', { body: { identifier, password } });
        if (error) throw error;
        if (!data?.session) throw new Error(data?.error || 'লগইন করা যায়নি।');
        const { data: sessionData, error: setError } = await c.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
        if (setError) throw setError;
        userId = sessionData.user.id;
      }
      say('লগইন সফল হয়েছে। Dashboard খুলছে…', 'success');
      await redirectByRole(userId);
    } catch (e) { console.error('Login error', e); say(readable(e), 'error'); }
    finally { loading(loginForm, false, 'লগইন করো'); }
  });

  registerForm.addEventListener('submit', async e => {
    e.preventDefault();
    clear();
    loading(registerForm, true, 'অ্যাকাউন্ট তৈরি করো');
    try {
      const c = client(), firstName = $('firstName').value.trim(), lastName = $('lastName').value.trim(), username = $('username').value.trim().toLowerCase(), email = $('regEmail').value.trim().toLowerCase(), phone = $('phone').value.trim(), password = $('regPassword').value;
      if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new Error('Username ৩–২৪ অক্ষরের হতে হবে; English letter, number ও underscore ব্যবহার করো।');
      if (password.length < 8) throw new Error('পাসওয়ার্ড কমপক্ষে ৮ অক্ষরের হতে হবে।');
      if (!/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[!@#$%^&*(),.?":{}|<>]/.test(password)) throw new Error('পাসওয়ার্ডে অন্তত একটি বড় হাতের অক্ষর, একটি সংখ্যা ও একটি বিশেষ চিহ্ন থাকতে হবে।');
      if (phone && !/^01[3-9]\d{8}$/.test(phone)) throw new Error('বাংলাদেশের সঠিক ১১ সংখ্যার ফোন নম্বর লিখো অথবা ফাঁকা রাখো।');
      const { data: available, error: checkError } = await c.rpc('username_available', { u: username });
      if (checkError) throw checkError;
      if (available === false) throw new Error('এই Username আগে থেকেই ব্যবহৃত হচ্ছে।');
      const { data, error } = await c.auth.signUp({ email, password, options: { data: { username, first_name: firstName, last_name: lastName, phone: phone || null } } });
      if (error) throw error;
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new Error('এই ইমেইল দিয়ে আগে থেকেই অ্যাকাউন্ট আছে।');
      registerForm.reset();
      if (data.session) { say('অ্যাকাউন্ট তৈরি হয়েছে। Dashboard-এ নেওয়া হচ্ছে…', 'success'); await redirectByRole(data.user.id); }
      else { $('loginEmail').value = email; switchView('login'); say('অ্যাকাউন্ট তৈরি হয়েছে। ইমেইলে পাঠানো confirmation link-এ ক্লিক করে Login করো।', 'success'); }
    } catch (e) { console.error('Registration error', e); say(readable(e), 'error'); }
    finally { loading(registerForm, false, 'অ্যাকাউন্ট তৈরি করো'); }
  });

  /* Already signed in? Go straight to the dashboard. */
  (async () => {
    try {
      const { data, error } = await client().auth.getSession();
      if (error) throw error;
      if (data.session) await redirectByRole(data.session.user.id);
    } catch (e) { console.error(e); say(readable(e), 'error'); }
  })();
})();
