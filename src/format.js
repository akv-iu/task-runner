const REPO_SLUGS = {
  FE: 'OneCommunityGlobal/HighestGoodNetworkApp',
  BE: 'OneCommunityGlobal/HGNRest',
};

const prUrl = (repo, number) => `https://github.com/${REPO_SLUGS[repo]}/pull/${number}`;

// Slack mrkdwn link, shown as "FE #5846".
const prLink = (repo, number) => `<${prUrl(repo, number)}|${repo} #${number}>`;

const prList = (prs) => prs.map((p) => prLink(p.repo, p.number)).join(' · ');

// Local evidence folder for a task: the frontend PR number, or BE-<n> when there is none.
function evidenceFolderName(prs) {
  const fe = prs.find((p) => p.repo === 'FE');
  if (fe) return String(fe.number);
  const be = prs.find((p) => p.repo === 'BE');
  return be ? `BE-${be.number}` : null;
}

module.exports = { REPO_SLUGS, prUrl, prLink, prList, evidenceFolderName };
