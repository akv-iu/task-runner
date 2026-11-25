// One-time local Gmail OAuth login; sending is an explicit opt-in (--send). The old --gmail flag is accepted and ignored.
const fs = require('node:fs');
const http = require('node:http');
const { execFile } = require('node:child_process');
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto');
const { CLIENT_PATH, oauthClient, GMAIL_SCOPES, GMAIL_SEND_SCOPE, GMAIL_TOKEN_PATH } = require('../src/gmail');
const wantsSend = process.argv.includes('--send');
const scopes = [...GMAIL_SCOPES, ...(wantsSend ? [GMAIL_SEND_SCOPE] : [])];
const tokenPath = GMAIL_TOKEN_PATH;
const access = wantsSend ? 'read and send' : 'read-only';
if (!fs.existsSync(CLIENT_PATH)) {
  console.error(`Put your OAuth Desktop app client JSON at ${CLIENT_PATH} first.`);
  process.exit(1);
}
const state = randomBytes(32).toString('hex');
const verifier = randomBytes(32).toString('base64url');
const challenge = createHash('sha256').update(verifier).digest('base64url');
let client, redirectUri, timeout;
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const supplied = Buffer.from(url.searchParams.get('state') || '');
  const expected = Buffer.from(state);
  if (req.method !== 'GET' || url.pathname !== '/oauth2callback' || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    res.writeHead(400).end('Invalid OAuth callback.'); return;
  }
  if (url.searchParams.has('error')) {
    res.end('Authorization was declined. You can close this tab.');
    clearTimeout(timeout); server.close(); return;
  }
  const code = url.searchParams.get('code');
  if (!code) return res.writeHead(400).end('Missing authorization code.');
  try {
    const { tokens } = await client.getToken({ code, redirect_uri: redirectUri, codeVerifier: verifier });
    if (!tokens.access_token || !tokens.refresh_token) throw new Error('No offline token returned. Retry and grant consent.');
    fs.mkdirSync(require('node:path').dirname(tokenPath), { recursive: true });
    fs.writeFileSync(tokenPath, JSON.stringify(tokens, null, 2));
    res.end('Gmail is connected. You can close this tab.');
    console.log(`Connected Gmail (${access}). Token stored privately.`);
  } catch (error) {
    res.writeHead(500).end('Login failed. Check the terminal and try again.');
    console.error(`OAuth exchange failed: ${error.code || error.name}`);
    process.exitCode = 1;
  } finally { clearTimeout(timeout); server.close(); }
});
server.listen(0, '127.0.0.1', () => {
  redirectUri = `http://127.0.0.1:${server.address().port}/oauth2callback`;
  client = oauthClient();
  const authUrl = client.generateAuthUrl({ access_type: 'offline', prompt: 'consent', scope: scopes,
    redirect_uri: redirectUri, state, code_challenge: challenge, code_challenge_method: 'S256' });
  console.log(`Opening Gmail ${access} authorization. Complete it within five minutes.`);
  execFile('rundll32.exe', ['url.dll,FileProtocolHandler', authUrl], { windowsHide: true }, (error) => {
    if (error) console.error('Could not open the browser. Run the login script from your Windows terminal.');
  });
  timeout = setTimeout(() => { console.error('OAuth login timed out. Run the script again.'); server.close(); process.exitCode = 1; }, 300000);
});
server.on('error', (error) => { console.error(`OAuth listener failed: ${error.code}`); process.exitCode = 1; });
