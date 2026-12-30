// Minimal SMTP client (STARTTLS + AUTH LOGIN) and the ICAI CA GPT email templates.
// No npm dependencies: speaks SMTP directly over node:net / node:tls.
const net = require('net');
const tls = require('tls');
const crypto = require('crypto');

const HOST = process.env.SMTP_HOST || '';
const PORT = Number(process.env.SMTP_PORT || 587);
const USER = process.env.SMTP_USER || '';
const PASS = process.env.SMTP_PASS || '';
const FROM = process.env.MAIL_FROM || 'ICAI CA GPT <noreply@cagpt.aiicai.in>';
const REPLY_TO = process.env.MAIL_REPLY_TO || '';
const APP_URL = process.env.APP_URL || 'http://localhost:3000';
const BRAND = 'ICAI CA GPT';

const configured = () => Boolean(HOST && USER && PASS);

// ---------- SMTP plumbing ----------
function reader(sock) {
  let buf = '';
  let waiter = null;
  const done = b => {
    if (!b.endsWith('\r\n')) return false;
    const lines = b.split('\r\n').filter(Boolean);
    return lines.length > 0 && /^\d{3} /.test(lines[lines.length - 1]);
  };
  const flush = () => {
    if (waiter && done(buf)) {
      const text = buf;
      buf = '';
      const w = waiter;
      waiter = null;
      w.resolve({ code: Number(text.slice(0, 3)), text: text.trim() });
    }
  };
  sock.setEncoding('utf8');
  sock.on('data', d => { buf += d; flush(); });
  return {
    read() {
      return new Promise((resolve, reject) => {
        waiter = { resolve, reject };
        flush();
      });
    },
  };
}

function connect(host, port, timeout) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host, port });
    sock.setTimeout(timeout);
    sock.once('connect', () => resolve(sock));
    sock.once('timeout', () => { sock.destroy(); reject(new Error('SMTP connection timed out')); });
    sock.once('error', reject);
  });
}

function upgrade(sock, host, timeout) {
  return new Promise((resolve, reject) => {
    const sec = tls.connect({ socket: sock, servername: host });
    sec.setTimeout(timeout);
    sec.once('secureConnect', () => resolve(sec));
    sec.once('timeout', () => { sec.destroy(); reject(new Error('TLS handshake timed out')); });
    sec.once('error', reject);
  });
}

function encodeHeader(s) {
  // RFC 2047 encoded-word only when the value is not plain ASCII.
  return /^[\x20-\x7E]*$/.test(s) ? s : '=?UTF-8?B?' + Buffer.from(s, 'utf8').toString('base64') + '?=';
}

function buildMessage({ to, subject, text, html, from = FROM, replyTo = REPLY_TO }) {
  const boundary = '_b_' + crypto.randomBytes(12).toString('hex');
  const headers = [
    `From: ${from}`,
    `To: ${to}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${crypto.randomBytes(12).toString('hex')}@cagpt.aiicai.in>`,
    'MIME-Version: 1.0',
  ];
  if (replyTo) headers.push(`Reply-To: ${replyTo}`);
  headers.push(`Content-Type: multipart/alternative; boundary="${boundary}"`);

  const part = (type, body) =>
    `--${boundary}\r\nContent-Type: ${type}; charset=UTF-8\r\n` +
    `Content-Transfer-Encoding: base64\r\n\r\n` +
    Buffer.from(body, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n') + '\r\n';

  return headers.join('\r\n') + '\r\n\r\n' +
    part('text/plain', text) +
    (html ? part('text/html', html) : '') +
    `--${boundary}--\r\n`;
}

const addrOnly = v => { const m = String(v).match(/<([^>]+)>/); return m ? m[1] : String(v).trim(); };

async function sendMail({ to, subject, text, html, from = FROM }) {
  if (!configured()) throw new Error('SMTP is not configured on this server');
  const timeout = 25000;
  let sock = await connect(HOST, PORT, timeout);
  let io = reader(sock);
  const expect = async (ok, step) => {
    const r = await io.read();
    if (!ok.includes(r.code)) throw new Error(`SMTP ${step} failed: ${r.text.slice(0, 180)}`);
    return r;
  };
  const say = line => sock.write(line + '\r\n');

  try {
    await expect([220], 'greeting');
    say('EHLO cagpt.aiicai.in');
    await expect([250], 'EHLO');
    say('STARTTLS');
    await expect([220], 'STARTTLS');

    sock = await upgrade(sock, HOST, timeout);
    io = reader(sock);
    say('EHLO cagpt.aiicai.in');
    await expect([250], 'EHLO (TLS)');

    say('AUTH LOGIN');
    await expect([334], 'AUTH');
    say(Buffer.from(USER, 'utf8').toString('base64'));
    await expect([334], 'AUTH user');
    say(Buffer.from(PASS, 'utf8').toString('base64'));
    await expect([235], 'AUTH password');

    say(`MAIL FROM:<${addrOnly(from)}>`);
    await expect([250], 'MAIL FROM');
    say(`RCPT TO:<${addrOnly(to)}>`);
    await expect([250, 251], 'RCPT TO');
    say('DATA');
    await expect([354], 'DATA');

    const body = buildMessage({ to, subject, text, html, from })
      .split('\r\n').map(l => (l.startsWith('.') ? '.' + l : l)).join('\r\n');
    sock.write(body + '\r\n.\r\n');
    const ok = await expect([250], 'message');

    say('QUIT');
    return { ok: true, response: ok.text.slice(0, 120) };
  } finally {
    try { sock.end(); sock.destroy(); } catch {}
  }
}

// ---------- Shared layout ----------
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function layout({ heading, intro, bodyHtml, footNote }) {
  return `<!doctype html><html><body style="margin:0;padding:0;background:#f4f5f7">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;padding:28px 12px">
<tr><td align="center">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:540px;background:#ffffff;border:1px solid #e3e6ec;border-radius:14px;overflow:hidden;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
    <tr><td style="padding:22px 28px;border-bottom:1px solid #eef0f4">
      <div style="font-size:16px;font-weight:700;color:#111827;letter-spacing:-.2px">${BRAND}</div>
      <div style="font-size:11px;color:#6b7280;letter-spacing:.9px;text-transform:uppercase;margin-top:2px">AI Committee, ICAI</div>
    </td></tr>
    <tr><td style="padding:28px">
      <h1 style="margin:0 0 10px;font-size:19px;color:#111827;font-weight:650">${esc(heading)}</h1>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.6;color:#4b5563">${intro}</p>
      ${bodyHtml}
    </td></tr>
    <tr><td style="padding:16px 28px 24px;border-top:1px solid #eef0f4">
      <p style="margin:0;font-size:11.5px;line-height:1.6;color:#9ca3af">${footNote}</p>
      <p style="margin:10px 0 0;font-size:11.5px;color:#9ca3af">Developed by the <strong style="color:#6b7280">AI Committee, ICAI</strong> · All rights reserved 2026</p>
    </td></tr>
  </table>
</td></tr></table></body></html>`;
}

const codeBox = code =>
  `<div style="font-size:32px;letter-spacing:10px;font-weight:700;color:#111827;background:#f3f4f6;border:1px solid #e3e6ec;border-radius:10px;padding:16px 20px;text-align:center;font-family:ui-monospace,Consolas,monospace">${esc(code)}</div>`;

const button = (href, label) =>
  `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="background:#1a1a1a;border-radius:9px">
   <a href="${esc(href)}" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none">${esc(label)}</a>
   </td></tr></table>`;

const detailRow = (k, v) =>
  `<tr><td style="padding:6px 0;font-size:13px;color:#6b7280;width:140px">${esc(k)}</td><td style="padding:6px 0;font-size:13px;color:#111827;font-weight:500">${esc(v)}</td></tr>`;

// ---------- Templates ----------
// Every placeholder comes from the database record of the user being mailed.
function otpEmail({ name, code, minutes = 10, ip }) {
  const subject = `${code} is your ${BRAND} sign-in code`;
  const text = `Hello ${name || 'there'},\n\nYour ${BRAND} sign-in code is ${code}.\n` +
    `It is valid for ${minutes} minutes and can be used once.\n` +
    (ip ? `Requested from ${ip}.\n` : '') +
    `\nIf you did not try to sign in, ignore this email and tell the AI Committee.\n\n` +
    `Developed by the AI Committee, ICAI.`;
  const html = layout({
    heading: 'Your sign-in code',
    intro: `Hello ${esc(name || 'there')}, use this one-time code to finish signing in to ${BRAND}.`,
    bodyHtml: codeBox(code) +
      `<p style="margin:18px 0 0;font-size:13px;color:#6b7280">Valid for ${minutes} minutes · can be used once${ip ? ` · requested from ${esc(ip)}` : ''}</p>`,
    footNote: 'If you did not try to sign in, you can ignore this email. Someone may have typed your address by mistake.',
  });
  return { subject, text, html };
}

function welcomeEmail({ name, username, email, tempPassword, url = APP_URL }) {
  const subject = `Your ${BRAND} account is ready`;
  const text = `Hello ${name},\n\nAn account has been created for you on ${BRAND}.\n\n` +
    `Sign in at: ${url}\nUsername: ${username}\nEmail: ${email}\n` +
    (tempPassword ? `Temporary password: ${tempPassword}\n\nYou will be asked to choose your own password the first time you sign in.\n` : '') +
    `\nKeep these details private. Do not share your password with anyone.\n\nDeveloped by the AI Committee, ICAI.`;
  const html = layout({
    heading: 'Your account is ready',
    intro: `Hello ${esc(name)}, an account has been created for you on <strong>${BRAND}</strong>, the assistant for Chartered Accountancy work.`,
    bodyHtml:
      `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;margin-bottom:22px">
        ${detailRow('Username', username)}
        ${detailRow('Email', email)}
        ${tempPassword ? detailRow('Temporary password', tempPassword) : ''}
      </table>` +
      button(url, 'Sign in now') +
      (tempPassword
        ? `<p style="margin:20px 0 0;font-size:13px;color:#6b7280">You will be asked to choose your own password the first time you sign in.</p>`
        : ''),
    footNote: 'Keep these details private. The AI Committee will never ask you for your password.',
  });
  return { subject, text, html };
}

function resetEmail({ name, link, minutes = 30, ip }) {
  const subject = `Reset your ${BRAND} password`;
  const text = `Hello ${name || 'there'},\n\nWe received a request to reset your ${BRAND} password.\n\n` +
    `Open this link to choose a new password:\n${link}\n\n` +
    `The link is valid for ${minutes} minutes and can be used once.\n` +
    (ip ? `Requested from ${ip}.\n` : '') +
    `\nIf you did not ask for this, ignore this email. Your password stays unchanged.\n\nDeveloped by the AI Committee, ICAI.`;
  const html = layout({
    heading: 'Reset your password',
    intro: `Hello ${esc(name || 'there')}, we received a request to reset your ${BRAND} password.`,
    bodyHtml: button(link, 'Choose a new password') +
      `<p style="margin:20px 0 6px;font-size:13px;color:#6b7280">The link is valid for ${minutes} minutes and can be used once${ip ? ` · requested from ${esc(ip)}` : ''}.</p>` +
      `<p style="margin:0;font-size:12px;color:#9ca3af;word-break:break-all">If the button does not work, copy this link:<br>${esc(link)}</p>`,
    footNote: 'If you did not ask for a password reset, ignore this email. Your password stays unchanged.',
  });
  return { subject, text, html };
}

function verifyEmail({ name, code, minutes = 10 }) {
  const subject = `${code} is your ${BRAND} verification code`;
  const text = `Hello ${name || 'there'},\n\nThank you for registering on ${BRAND}.\n` +
    `Your verification code is ${code}. It is valid for ${minutes} minutes and can be used once.\n\n` +
    `If you did not register, ignore this email.\n\nDeveloped by the AI Committee, ICAI.`;
  const html = layout({
    heading: 'Verify your email',
    intro: `Hello ${esc(name || 'there')}, enter this code to finish creating your ${BRAND} account.`,
    bodyHtml: codeBox(code) +
      `<p style="margin:18px 0 0;font-size:13px;color:#6b7280">Valid for ${minutes} minutes · can be used once</p>`,
    footNote: 'If you did not register, you can ignore this email.',
  });
  return { subject, text, html };
}

module.exports = { sendMail, configured, otpEmail, welcomeEmail, resetEmail, verifyEmail, FROM, APP_URL };
