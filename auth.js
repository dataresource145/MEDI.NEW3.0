(() => {
  'use strict';

  const $ = selector => document.querySelector(selector);
  const config = window.MEDISCAN_CONFIG || {};
  const configured = /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(config.supabaseUrl || '')
    && (/^sb_publishable_/i.test(config.supabasePublishableKey || '') || /^eyJ/.test(config.supabasePublishableKey || ''));
  let client = null;

  function status(message, type = '') {
    const element = $('#authStatus');
    if (!element) return;
    element.textContent = message;
    element.className = `form-status${type ? ` is-${type}` : ''}`;
  }

  function setBusy(busy, label) {
    const button = $('#authSubmit');
    if (!button) return;
    if (!button.dataset.label) button.dataset.label = button.textContent;
    button.disabled = busy;
    button.textContent = busy ? label : button.dataset.label;
  }

  document.querySelectorAll('[data-password-toggle]').forEach(button => {
    button.addEventListener('click', () => {
      const input = document.getElementById(button.dataset.passwordToggle);
      if (!input) return;
      const reveal = input.type === 'password';
      input.type = reveal ? 'text' : 'password';
      button.textContent = reveal ? 'Hide' : 'Show';
      button.setAttribute('aria-pressed', String(reveal));
    });
  });

  async function boot() {
    if (!configured || !window.supabase?.createClient) {
      $('#setupNotice').hidden = false;
      $('#authSubmit').disabled = true;
      status('This deployment is waiting for the owner to connect Supabase.', 'error');
      return;
    }
    client = window.supabase.createClient(config.supabaseUrl, config.supabasePublishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    client.auth.onAuthStateChange((event, session) => {
      if (document.body.dataset.authPage === 'reset' && session && (event === 'PASSWORD_RECOVERY' || event === 'SIGNED_IN')) {
        $('#authSubmit').disabled = false;
        status('Recovery link accepted. Choose your new password.', 'success');
      }
    });
    const { data } = await client.auth.getSession();
    if (data.session && document.body.dataset.authPage !== 'reset') window.location.replace('dashboard.html');
    if (!data.session && document.body.dataset.authPage === 'reset') {
      status('Open this page from the password-reset link in your email.', 'error');
      $('#authSubmit').disabled = true;
    }
  }

  $('#signupForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!client) return;
    const fullName = $('#fullName').value.trim().replace(/\s+/g, ' ');
    const age = Number($('#age').value);
    const email = $('#email').value.trim().toLowerCase();
    const password = $('#password').value;
    if (fullName.length < 2) return status('Enter your full name.', 'error');
    if (!Number.isInteger(age) || age < 1 || age > 120) return status('Enter an age from 1 to 120.', 'error');
    if (password !== $('#confirmPassword').value) return status('Passwords do not match.', 'error');
    if (password.length < 8) return status('Use at least 8 characters for your password.', 'error');
    if (!$('#consent').checked) return status('Please confirm the safety notice to continue.', 'error');
    setBusy(true, 'Creating account…');
    status('');
    const { data, error } = await client.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: new URL('dashboard.html', window.location.href).href,
        data: { full_name: fullName, age, consent_given: true, consent_version: '2026-08-17' }
      }
    });
    if (error) {
      status(error.message || 'Account creation failed. Please try again.', 'error');
      setBusy(false);
      return;
    }
    if (data.session) {
      window.location.replace('dashboard.html');
      return;
    }
    $('#signupForm').hidden = true;
    $('#authSuccess').hidden = false;
    status('');
  });

  $('#signinForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!client) return;
    setBusy(true, 'Signing in…');
    status('');
    const { error } = await client.auth.signInWithPassword({
      email: $('#email').value.trim().toLowerCase(),
      password: $('#password').value
    });
    if (error) {
      status(error.message || 'Sign in failed. Check your details and try again.', 'error');
      setBusy(false);
      return;
    }
    window.location.replace('dashboard.html');
  });

  $('#forgotPassword')?.addEventListener('click', async () => {
    if (!client) return;
    const email = $('#email').value.trim().toLowerCase();
    if (!email || !$('#email').checkValidity()) {
      status('Enter your email first, then request the reset link.', 'error');
      $('#email').focus();
      return;
    }
    $('#forgotPassword').disabled = true;
    const { error } = await client.auth.resetPasswordForEmail(email, {
      redirectTo: new URL('reset-password.html', window.location.href).href
    });
    status(error ? (error.message || 'Could not send the reset email.') : 'Password reset email sent. Check your inbox.', error ? 'error' : 'success');
    $('#forgotPassword').disabled = false;
  });

  $('#resetForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    if (!client) return;
    const password = $('#password').value;
    if (password.length < 8) return status('Use at least 8 characters for your new password.', 'error');
    if (password !== $('#confirmPassword').value) return status('Passwords do not match.', 'error');
    setBusy(true, 'Updating password…');
    const { error } = await client.auth.updateUser({ password });
    if (error) {
      status(error.message || 'Password update failed.', 'error');
      setBusy(false);
      return;
    }
    status('Password updated. Opening your dashboard…', 'success');
    window.setTimeout(() => window.location.replace('dashboard.html'), 700);
  });

  boot();
})();
