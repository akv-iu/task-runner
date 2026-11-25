// Optional GitHub email notifications and self-addressed reports. Mail never becomes agent instructions.
const fs = require('node:fs');
const path = require('node:path');
const { config } = require('./config');
const { logEvent } = require('./log');
const { createHash } = require('node:crypto');

const CLIENT_PATH = path.join(config.secretsDir, 'google-client.json');
function oauthClient() {
  const { google } = require('googleapis');
  const raw = JSON.parse(fs.readFileSync(CLIENT_PATH, 'utf8'));
  const c = raw.installed || raw.web;
  return new google.auth.OAuth2(c.client_id, c.client_secret, c.redirect_uris?.[0]);
}

const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.readonly'];
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GMAIL_TOKEN_PATH = path.join(config.secretsDir, 'gmail-token.json');
let api;
function gmailApi() {
  if (api) return api;
  if (!fs.existsSync(GMAIL_TOKEN_PATH)) throw new Error('Gmail is not connected. Run: node scripts/google-login.js --gmail');
  const { google } = require('googleapis');
  const auth = oauthClient();
  auth.setCredentials(JSON.parse(fs.readFileSync(GMAIL_TOKEN_PATH, 'utf8')));
  auth.on('tokens', (tokens) => {
    const previous = JSON.parse(fs.readFileSync(GMAIL_TOKEN_PATH, 'utf8'));
    fs.writeFileSync(GMAIL_TOKEN_PATH, JSON.stringify({ ...previous, ...tokens }, null, 2));
  });
  api = google.gmail({ version: 'v1', auth });
  return api;
}

function createGmailMonitor({ state, post, apiFactory = gmailApi }) {
  let polling = false;
  async function poll() {
    if (polling) return;
    polling = true;
    try {
      const api = apiFactory();
      const found = [];
      let pageToken;
      do {
        const { data } = await api.users.messages.list({ userId: 'me',
          q: config.gmail?.query || 'from:notifications@github.com newer_than:7d {HighestGoodNetworkApp HGNRest}',
          maxResults: 100, pageToken }, { timeout: 30000 });
        found.push(...(data.messages || []));
        pageToken = data.nextPageToken;
      } while (pageToken);
      if (!state.gmailSeen) {
        // First connection establishes a baseline; it does not flood Slack with old mail.
        state.gmailSeen = found.map((m) => m.id);
        state.save();
        logEvent('gmail_baseline', { count: found.length });
        return;
      }
      const seen = new Set(state.gmailSeen);
      for (const message of found.filter((m) => !seen.has(m.id)).reverse()) {
        const { data } = await api.users.messages.get({ userId: 'me', id: message.id,
          format: 'metadata', metadataHeaders: ['Subject', 'From'] }, { timeout: 30000 });
        const subject = data.payload?.headers?.find((h) => h.name.toLowerCase() === 'subject')?.value || 'GitHub notification';
        // Disable Slack formatting so email headers cannot inject mentions or links.
        await post({ text: `GitHub email: ${subject.slice(0, 250)}\nhttps://mail.google.com/mail/u/0/#all/${encodeURIComponent(message.threadId)}`,
          mrkdwn: false, unfurl_links: false, unfurl_media: false });
        seen.add(message.id);
        state.gmailSeen = [...seen];
        state.save();
      }
      // Retain only IDs in this query window after every successful complete poll.
      state.gmailSeen = found.map((m) => m.id);
      state.save();
    } finally { polling = false; }
  }
  return { poll };
}
function reportMessage(email, { key, subject, text }) {
  if (typeof email !== 'string' || !/^[^\s<>,;"@]+@[^\s<>,;"@]+$/.test(email)) throw new Error('Gmail profile did not return a valid email address');
  if (typeof subject !== 'string' || typeof text !== 'string' || !key) throw new Error('A report needs a key, subject, and text');
  // Fold encoded words on UTF-8 character boundaries; headers never contain model-provided newlines.
  const words = [];
  let chunk = '';
  for (const char of subject.replace(/\s+/g, ' ').slice(0, 200)) {
    if (Buffer.byteLength(chunk + char) > 42) { words.push(chunk); chunk = ''; }
    chunk += char;
  }
  if (chunk) words.push(chunk);
  const encodedSubject = words.map((word) => `=?UTF-8?B?${Buffer.from(word).toString('base64')}?=`).join('\r\n ');
  const messageId = `<${createHash('sha256').update(key).digest('hex')}@task-runner.local>`;
  const body = Buffer.from(text).toString('base64').match(/.{1,76}/g)?.join('\r\n') || '';
  const message = [`From: ${email}`, `To: ${email}`, `Subject: ${encodedSubject}`, `Message-ID: ${messageId}`,
    `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64', '', body].join('\r\n');
  return Buffer.from(message).toString('base64url');
}

let sends = Promise.resolve();
function sendSelfReport(state, report, apiFactory = gmailApi) {
  const run = async () => {
    report.signal?.throwIfAborted();
    state.gmailSent ||= {};
    const previous = state.gmailSent[report.key];
    if (previous?.status === 'sent') return { status: 'already_sent' };
    if (['sending', 'uncertain'].includes(previous?.status)) return { status: 'uncertain' };
    const api = apiFactory();
    const { data: profile } = await api.users.getProfile({ userId: 'me' }, { timeout: 30000, signal: report.signal });
    const raw = reportMessage(profile.emailAddress, report);
    report.signal?.throwIfAborted();
    state.gmailSent[report.key] = { status: 'sending' };
    state.save();
    try {
      const { data } = await api.users.messages.send({ userId: 'me', requestBody: { raw } },
        { timeout: 30000, retry: false, signal: report.signal });
      state.gmailSent[report.key] = { status: 'sent', messageId: data.id };
      state.save();
      logEvent('gmail_report_sent', { key: report.key });
      return { status: 'sent' };
    } catch (error) {
      const code = Number(error.response?.status || error.code);
      // A lost response can follow delivery. Never automatically resend an uncertain submission.
      const status = code >= 400 && code < 500 && code !== 408 ? 'failed' : 'uncertain';
      state.gmailSent[report.key] = { status, code: Number.isFinite(code) ? code : (error.code || error.name) };
      state.save();
      logEvent('gmail_report_failed', { key: report.key, status, code: state.gmailSent[report.key].code });
      throw error;
    }
  };
  const result = sends.then(run);
  sends = result.catch(() => {});
  return result;
}

module.exports = { CLIENT_PATH, oauthClient, GMAIL_SCOPES, GMAIL_SEND_SCOPE, GMAIL_TOKEN_PATH, gmailApi, createGmailMonitor, reportMessage, sendSelfReport };
