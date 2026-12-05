/* MCQ Master — reset password page logic.
   External file (not inline) so the Content-Security-Policy can block inline scripts. */
const form = $('#resetForm'), note = $('#note');
const ready = () => { form.classList.remove('hidden'); note.textContent = 'নতুন password দাও (কমপক্ষে ৮ অক্ষর, বড় হাতের অক্ষর, সংখ্যা ও বিশেষ চিহ্নসহ)।'; };
if (!window.supabaseClient) { note.textContent = 'Supabase load হয়নি। Internet check করো।'; }
else {
  supabase.auth.onAuthStateChange((ev) => { if (ev === 'PASSWORD_RECOVERY') ready(); });
  setTimeout(async () => {
    const { data } = await supabase.auth.getSession();
    if (data.session) ready();
    else if (form.classList.contains('hidden')) note.textContent = 'Link মেয়াদোত্তীর্ণ বা ভুল। Login পাতা থেকে আবার "Forgot password" চাপো।';
  }, 1500);
  form.onsubmit = async e => {
    e.preventDefault();
    const p = $('#newPass').value;
    if (p.length < 8) return toast('Password কমপক্ষে ৮ অক্ষরের হতে হবে।', 'error');
    if (!/[A-Z]/.test(p) || !/[0-9]/.test(p) || !/[!@#$%^&*(),.?":{}|<>]/.test(p)) return toast('Password-এ কমপক্ষে একটি বড় হাতের অক্ষর, একটি সংখ্যা ও একটি বিশেষ চিহ্ন থাকতে হবে।', 'error');
    if (p !== $('#newPass2').value) return toast('দুইটা password মেলেনি।', 'error');
    const { error } = await supabase.auth.updateUser({ password: p });
    if (error) return toast(error.message, 'error');
    toast('Password বদলেছে।');
    await supabase.auth.signOut();
    setTimeout(() => location.replace('index.html'), 1200);
  };
}
