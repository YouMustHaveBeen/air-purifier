// First-run login: QR code on a computer, phone number + code on a phone; cloud password only if one is set.
import { T } from './texts.js';
import * as tg from './telegram.js';

const $ = (s) => document.querySelector(s);

// Only Telegram's error code goes to the console, never codes or passwords.
const logError = (e) => console.warn('Login error:', e?.errorMessage || e?.message || e);

function showError(on) {
  const el = $('#login-err');
  el.textContent = T.loginError;
  el.hidden = !on;
}

// Shows one input and resolves with its value when submitted.
function ask(kind) {
  const form = $('#login-form');
  const input = $('#login-input');
  const cfg = {
    phone: { label: T.phone, type: 'tel', btn: T.next, ac: 'tel' },
    code: { label: T.code, type: 'text', btn: T.login, ac: 'one-time-code', mode: 'numeric' },
    password: { label: T.password, type: 'password', btn: T.login, ac: 'current-password' },
  }[kind];
  $('#qr-box').hidden = true;
  form.hidden = false;
  $('#login-label').textContent = cfg.label;
  $('#login-btn').textContent = cfg.btn;
  input.type = cfg.type;
  input.autocomplete = cfg.ac;
  input.inputMode = cfg.mode || '';
  input.value = '';
  input.focus();
  return new Promise((resolve) => {
    form.onsubmit = (e) => {
      e.preventDefault();
      const v = input.value.trim();
      if (!v) return;
      form.onsubmit = null;
      showError(false);
      resolve(v);
    };
  });
}

// The QR library is a separate file, needed only for the sign-in: it is loaded when the sign-in screen opens
// (not at the QR itself: a screen left open across an update would not find this version's file on the site).
let qrPromise = null;
const qrLib = () => (qrPromise ||= import('qrcode').then((m) => m.default).catch((e) => { qrPromise = null; throw e; }));

async function showQr(url) {
  $('#login-form').hidden = true;
  $('#qr-box').hidden = false;
  $('#qr-hint').textContent = T.qrHint;
  const QRCode = await qrLib();
  await QRCode.toCanvas($('#qr'), url, { width: 240, margin: 1 });
}

export async function runLogin() {
  $('#login').hidden = false;
  qrLib().catch(() => {});
  const onComputer = matchMedia('(pointer: fine)').matches;
  for (;;) {
    try {
      if (onComputer) {
        await tg.loginWithQr({
          onQr: showQr,
          password: () => ask('password'),
          onError: async (e) => { logError(e); showError(true); return false; },
        });
      } else {
        await tg.loginWithPhone({
          phone: () => ask('phone'),
          code: () => ask('code'),
          password: () => ask('password'),
          // A number without an account cannot be fixed by retrying the code, so start over.
          onError: async (e) => { logError(e); showError(true); return e?.message === 'NOT_REGISTERED'; },
        });
      }
      break;
    } catch (e) {
      logError(e);
      showError(true);
    }
  }
  $('#login').hidden = true;
}
