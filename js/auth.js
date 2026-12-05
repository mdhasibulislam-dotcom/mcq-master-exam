/* MCQ Master authentication — email, username or phone via Supabase Edge Function; Google via OAuth */
(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const client = () => {
    if (window.supabaseConfigError) throw new Error(window.supabaseConfigError);
    if (!window.supabaseClient) throw new Error('Supabase client was not created.');
    return window.supabaseClient;
  };

  const loginForm = $('loginForm'), registerForm = $('registerForm'), message = $('authMessage');
  if (!loginForm || !registerForm || !message) return;

  function say(t, type = 'info') { message.textContent = t; message.className = `auth-message show ${type}`; }
  function clear() { message.textContent = ''; message.className = 'auth-message'; }

  function readable(e) {
    const m = e?.message || String(e);
    if (/invalid login credentials|invalid identifier/i.test(m)) return 'Incorrect information or password.';
    if (/email not confirmed/i.test(m)) return 'Please confirm your email before logging in.';
    if (/user already registered/i.test(m)) return 'An account already exists with this email.';
    if (/username.*(already|unique)|duplicate key/i.test(m)) return 'This username is already taken.';
    if (/phone/i.test(m) && /duplicate|unique/i.test(m)) return 'An account already exists with this phone number.';
    if (/failed to fetch|networkerror|load failed/i.test(m)) return 'Please check your internet or Supabase connection.';
    return m;
  }

  function switchView(view) {
    const reg = view === 'register';
    loginForm.classList.toggle('is-hidden', reg);
    registerForm.classList.toggle('is-hidden', !reg);
    $('authTitle').textContent = reg ? 'Create a new account' : 'Welcome Back!';
    $('authSubtitle').textContent = reg ? 'Create your Student Account with your details.' : 'Login to continue your learning journey';
    $('loginHint')?.classList.toggle('is-hidden', reg);
    $('registerHint')?.classList.toggle('is-hidden', !reg);
    document.querySelectorAll('.auth-tab').forEach(t => {
      const a = t.dataset.view === view;
      t.classList.toggle('active', a);
      t.setAttribute('aria-selected', String(a));
    });
    clear();
  }
  document.querySelectorAll('[data-view]').forEach(el => el.addEventListener('click', () => switchView(el.dataset.view)));
  document.querySelectorAll('[data-switch]').forEach(el => el.addEventListener('click', () => switchView(el.dataset.switch)));

  const EYE_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.036 12.322a1.012 1.012 0 010-.639C3.423 7.51 7.36 4.5 12 4.5c4.638 0 8.573 3.007 9.963 7.178.07.207.07.431 0 .639C20.577 16.49 16.64 19.5 12 19.5c-4.638 0-8.573-3.007-9.963-7.178z"/><path d="M15 12a3 3 0 11-6 0 3 3 0 016 0z"/></svg>';
  const EYE_OFF_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3.98 8.223A10.477 10.477 0 001.934 12C3.226 16.338 7.244 19.5 12 19.5c.993 0 1.953-.138 2.863-.395M6.228 6.228A10.45 10.45 0 0112 4.5c4.756 0 8.773 3.162 10.065 7.498a10.523 10.523 0 01-4.293 5.774M6.228 6.228L3 3m3.228 3.228l3.65 3.65m7.894 7.894L21 21m-3.228-3.228l-3.65-3.65m0 0a3 3 0 10-4.243-4.243m4.242 4.242L9.88 9.88"/></svg>';

  document.querySelectorAll('.password-toggle').forEach(btn => btn.addEventListener('click', () => {
    const input = $(btn.dataset.target);
    if (!input) return;
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.innerHTML = show ? EYE_OFF_SVG : EYE_SVG;
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  }));

  const remember = $('rememberMe');
  if (remember) {
    remember.checked = Boolean(window.getAuthPersistence?.());
    remember.addEventListener('change', () => window.setAuthPersistence?.(remember.checked));
  }

  function loading(form, on, label) {
    const b = form.querySelector('button[type="submit"]');
    b.disabled = on;
    b.dataset.originalHtml ||= b.innerHTML;
    b.innerHTML = on ? 'Please wait…' : b.dataset.originalHtml;
  }

  async function redirectByRole(userId) {
    const { data: profile, error } = await client().from('profiles').select('role').eq('id', userId).maybeSingle();
    if (error) throw error;
    if (!profile) throw new Error('Profile not found. Please check whether the database migration has been run.');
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
    if (!identifier || !identifier.includes('@')) return say('Please enter your email address to reset your password.', 'error');
    try {
      const base = location.origin + location.pathname.replace(/[^/]*$/, '');
      const { error } = await client().auth.resetPasswordForEmail(identifier, { redirectTo: base + 'reset.html' });
      if (error) throw error;
      say('Password reset link sent. Please check your Inbox and Spam folder.', 'success');
    } catch (e) { say(readable(e), 'error'); }
  });

  loginForm.addEventListener('submit', async e => {
    e.preventDefault();
    clear();
    loading(loginForm, true, 'Login');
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
        if (!data?.session) throw new Error(data?.error || 'Could not log in.');
        const { data: sessionData, error: setError } = await c.auth.setSession({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
        if (setError) throw setError;
        userId = sessionData.user.id;
      }
      say('Login successful. Opening dashboard…', 'success');
      await redirectByRole(userId);
    } catch (e) { console.error('Login error', e); say(readable(e), 'error'); }
    finally { loading(loginForm, false, 'Login'); }
  });

  registerForm.addEventListener('submit', async e => {
    e.preventDefault();
    clear();
    loading(registerForm, true, 'Create Account');
    try {
      const c = client(), firstName = $('firstName').value.trim(), lastName = $('lastName').value.trim(), username = $('username').value.trim().toLowerCase(), email = $('regEmail').value.trim().toLowerCase(), phone = $('phone').value.trim(), password = $('regPassword').value;
      if (!/^[a-z0-9_]{3,24}$/.test(username)) throw new Error('Username must be 3–24 characters; use English letters, numbers and underscore.');
      if (password.length < 8) throw new Error('Password must be at least 8 characters.');
      if (!/[A-Z]/.test(password) || !/[0-9]/.test(password) || !/[!@#$%^&*(),.?":{}|<>]/.test(password)) throw new Error('Password must contain at least one uppercase letter, one number and one special character.');
      if (phone && !/^01[3-9]\d{8}$/.test(phone)) throw new Error('Please enter a valid 11-digit Bangladeshi phone number or leave it blank.');
      const { data: available, error: checkError } = await c.rpc('username_available', { u: username });
      if (checkError) throw checkError;
      if (available === false) throw new Error('This username is already taken.');
      const { data, error } = await c.auth.signUp({ email, password, options: { data: { username, first_name: firstName, last_name: lastName, phone: phone || null } } });
      if (error) throw error;
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) throw new Error('An account already exists with this email.');
      registerForm.reset();
      if (data.session) { say('Account created. Taking you to the dashboard…', 'success'); await redirectByRole(data.user.id); }
      else { $('loginEmail').value = email; switchView('login'); say('Account created. Click the confirmation link sent to your email, then log in.', 'success'); }
    } catch (e) { console.error('Registration error', e); say(readable(e), 'error'); }
    finally { loading(registerForm, false, 'Create Account'); }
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
