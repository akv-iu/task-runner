const path = require('node:path');

// Upper-case drive letter, so paths match saved state however Node was launched (d:\ vs D:\).
const root = path.resolve(__dirname, '..').replace(/^[a-z](?=:)/, (drive) => drive.toUpperCase());
require('dotenv').config({ path: path.join(root, '.env'), quiet: true });

const env = process.env;
// Folder holding the frontend and backend clones, plus the runner's worktrees and evidence.
// Resolved once against the runner folder: engines run in other folders and would misread a relative path.
const projects = path.resolve(root, env.PROJECTS_DIR || path.join('..', 'One-Community'));

const config = {
  root,
  projects,
  evidenceRoot: path.join(projects, 'pr-evidence'),
  binDir: path.join(root, 'bin'),
  logsDir: path.join(root, 'logs'),
  secretsDir: path.join(root, '.secrets'),
  statePath: path.join(root, 'state.json'),
  repos: [
    { key: 'FE', slug: 'OneCommunityGlobal/HighestGoodNetworkApp', dir: path.join(projects, 'HighestGoodNetworkApp') },
    { key: 'BE', slug: 'OneCommunityGlobal/HGNRest', dir: path.join(projects, 'HGNRest') },
  ],
  // Filled from `gh api user` at startup when .env leaves it out.
  ghLogin: env.GITHUB_LOGIN || '',
  owner: null,
  models: { claude: env.CLAUDE_MODEL || 'claude-opus-5-5', codex: env.CODEX_MODEL || 'gpt-6.1-sol' },
  slack: {
    botToken: env.SLACK_BOT_TOKEN,
    appToken: env.SLACK_APP_TOKEN,
    userId: env.ALLOWED_SLACK_USER_ID,
    channelId: env.SLACK_CHANNEL_ID,
  },
  // Optional Healthchecks.io ping URLs; without them the scheduled jobs simply do not ping.
  healthchecks: { check: env.HC_CHECK_URL, report: env.HC_REPORT_URL },
  gmail: { enabled: env.GMAIL_ENABLED === 'true', sendReports: env.GMAIL_SEND_REPORTS === 'true', query: env.GMAIL_QUERY },
  triggerPort: 47800,
  chromePath: env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
};

// Branch-safe first word: accents are dropped (José -> Jose); other scripts leave nothing.
const branchName = (text) => String(text || '').trim().split(/\s+/)[0].normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9]/g, '');

// The person the runner works for. Their first name starts every branch and PR title; when
// the name has no Latin letters (李明), the GitHub login gives the branch name instead.
function setOwner(name, pronouns = env.OWNER_PRONOUNS || 'they/them', login = '') {
  const full = String(name || '').trim() || login;
  const first = branchName(full) || branchName(login);
  config.owner = { name: full, first, pronouns, branchPrefix: first ? `${first}_` : '' };
}
setOwner(env.OWNER_NAME);

const REQUIRED_ENV = [
  'SLACK_BOT_TOKEN',
  'SLACK_APP_TOKEN',
  'ALLOWED_SLACK_USER_ID',
  'SLACK_CHANNEL_ID',
];
const missingEnv = () => REQUIRED_ENV.filter((k) => !env[k]);

module.exports = { config, missingEnv, REQUIRED_ENV, setOwner };
