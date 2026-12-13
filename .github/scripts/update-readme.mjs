import { readFile, writeFile } from "node:fs/promises";

const username = process.env.GH_USERNAME || process.env.GITHUB_REPOSITORY_OWNER || "TheFriendOfficial";
const token = process.env.GITHUB_TOKEN;

const csv = (value) =>
  (value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

// The account that renders this README does not have to be the account that holds the
// projects. `PROJECT_OWNERS` lists the accounts whose public repositories are showcased;
// the live snapshot (followers, repos, updated) always describes `GH_USERNAME`.
const projectOwners = csv(process.env.PROJECT_OWNERS);
const owners = projectOwners.length > 0 ? projectOwners : [username];

// Optional explicit pins, `owner/repo`. Ordered, and never ranked, so a dud repository
// cannot out-rank a real project just because it was pushed more recently.
const featuredPins = csv(process.env.FEATURED_REPOS);

// Repositories to keep out of every generated list (empty repositories, placeholders).
const excludedRepos = new Set(csv(process.env.EXCLUDE_REPOS).map((name) => name.toLowerCase()));

if (!token) {
  throw new Error("GITHUB_TOKEN is required.");
}

const headers = {
  Accept: "application/vnd.github+json",
  Authorization: `Bearer ${token}`,
  "User-Agent": "mrnayekofficial-readme-updater",
};

async function gh(path) {
  const response = await fetch(`https://api.github.com${path}`, { headers });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`GitHub API ${path} failed: ${response.status} ${details}`);
  }

  return response.json();
}

async function getAllRepos(user) {
  const all = [];

  for (let page = 1; page <= 5; page += 1) {
    const repos = await gh(`/users/${user}/repos?per_page=100&page=${page}&sort=updated`);
    all.push(...repos);
    if (repos.length < 100) break;
  }

  return all;
}

function dateOnly(value) {
  if (!value) return "N/A";
  return new Date(value).toISOString().slice(0, 10);
}

function toK(n) {
  if (n < 1000) return `${n}`;
  return `${(n / 1000).toFixed(1)}k`;
}

function formatEvent(event) {
  const repo = event.repo?.name || "unknown/repo";
  const type = event.type || "Event";
  const when = dateOnly(event.created_at);

  if (type === "PushEvent") {
    const commits = event.payload?.commits?.length || 0;
    if (commits === 0) {
      return `- [${when}] PushEvent in \`${repo}\` (branch sync)`;
    }
    return `- [${when}] PushEvent in \`${repo}\` (${commits} commit${commits === 1 ? "" : "s"})`;
  }

  if (type === "PullRequestEvent") {
    const action = event.payload?.action || "updated";
    return `- [${when}] PullRequestEvent ${action} in \`${repo}\``;
  }

  if (type === "CreateEvent") {
    const refType = event.payload?.ref_type || "resource";
    return `- [${when}] CreateEvent (${refType}) in \`${repo}\``;
  }

  return `- [${when}] ${type} in \`${repo}\``;
}

// `<user>/<user>` — a repo that renders its owner's README, never a project.
function isProfileRepo(repo) {
  const owner = repo.owner?.login || "";
  return repo.name.toLowerCase() === owner.toLowerCase();
}

function isExcluded(repo) {
  return (
    excludedRepos.has(repo.name.toLowerCase()) || excludedRepos.has((repo.full_name || "").toLowerCase())
  );
}

function showcaseRepo(repo) {
  return !repo.fork && !repo.isEmpty && !isProfileRepo(repo) && !isExcluded(repo);
}

// REST has no `isEmpty`, and `size` rounds small repositories down to 0 KB, so nothing in
// a repository listing proves it has commits. Ask for one commit instead. Only ever called
// for the handful of repositories that are about to be pinned.
async function hasCommits(repo) {
  try {
    const commits = await gh(`/repos/${repo.full_name}/commits?per_page=1`);
    return Array.isArray(commits) && commits.length > 0;
  } catch (error) {
    // An empty repository answers 409 "Git Repository is empty." Anything else (rate limit,
    // transient failure) must not silently drop a real project.
    return !/empty/i.test(error.message);
  }
}

function buildFeaturedProjectsSection(repos) {
  const lines = [];
  const featured = repos;
  // Where "see all projects" points: the first project owner, falling back to the
  // account that renders this README.
  const seeAllOwner = featured[0]?.owner?.login || owners[0] || username;

  lines.push("<!-- FEATURED-PROJECTS:START -->");

  if (featured.length === 0) {
    lines.push("<p align=\"center\">No featured repositories available yet.</p>");
  } else {
    for (const repo of featured) {
      const owner = repo.owner?.login || username;
      lines.push("<p align=\"center\">");
      lines.push(`  <a href=\"${repo.html_url}\">`);
      lines.push(
        `    <img width=\"95%\" src=\"https://github-readme-stats.vercel.app/api/pin/?username=${owner}&repo=${encodeURIComponent(repo.name)}&theme=radical&hide_border=true&bg_color=0d1117&title_color=00ffff&icon_color=ff0066&text_color=ffffff\" />`
      );
      lines.push("  </a>");
      lines.push("</p>");
      lines.push("");
    }
  }

  lines.push("<p align=\"center\">");
  lines.push(`  <a href=\"https://github.com/${seeAllOwner}?tab=repositories\">`);
  lines.push(
    "    <img src=\"https://img.shields.io/badge/SEE%20ALL%20PROJECTS-081018?style=for-the-badge&logo=github&logoColor=13ffb1\" />"
  );
  lines.push("  </a>");
  lines.push("</p>");
  lines.push("<!-- FEATURED-PROJECTS:END -->");

  return lines.join("\n");
}

function buildAutoSection({ user, repos, events }) {
  const listed = repos.filter(showcaseRepo);

  const totalStars = listed.reduce((sum, repo) => sum + (repo.stargazers_count || 0), 0);
  const topRepos = [...listed]
    .sort((a, b) => {
      if ((b.stargazers_count || 0) !== (a.stargazers_count || 0)) {
        return (b.stargazers_count || 0) - (a.stargazers_count || 0);
      }
      return new Date(b.pushed_at) - new Date(a.pushed_at);
    })
    .slice(0, 5);

  const latestRepos = [...listed]
    .sort((a, b) => new Date(b.pushed_at) - new Date(a.pushed_at))
    .slice(0, 5);

  const latestEvents = events.slice(0, 5);

  const lines = [];
  lines.push("<!-- AUTO-DATA:START -->");
  lines.push("### Live Account Snapshot");
  lines.push("");
  lines.push(`- Profile: [@${username}](https://github.com/${username})`);
  lines.push(`- Followers: ${toK(user.followers || 0)}`);
  lines.push(`- Following: ${toK(user.following || 0)}`);
  lines.push(`- Public repos: ${toK(user.public_repos || 0)}`);
  lines.push(`- Total stars (all projects): ${toK(totalStars)}`);
  lines.push(`- Profile updated: ${dateOnly(user.updated_at)}`);
  lines.push("");
  lines.push("### Top Starred Repositories");
  lines.push("");

  if (topRepos.length === 0) {
    lines.push("- No public repositories found yet.");
  } else {
    for (const repo of topRepos) {
      lines.push(`- [${repo.name}](${repo.html_url}) - ${repo.stargazers_count || 0} stars`);
    }
  }

  lines.push("");
  lines.push("### Recently Updated Repositories");
  lines.push("");

  if (latestRepos.length === 0) {
    lines.push("- No repository updates found yet.");
  } else {
    for (const repo of latestRepos) {
      lines.push(`- [${repo.name}](${repo.html_url}) - pushed ${dateOnly(repo.pushed_at)}`);
    }
  }

  lines.push("");
  lines.push("### Recent Public Activity");
  lines.push("");

  if (latestEvents.length === 0) {
    lines.push("- No recent public activity found.");
  } else {
    for (const event of latestEvents) {
      lines.push(formatEvent(event));
    }
  }

  lines.push("");
  lines.push("_This section is auto-updated every 6 hours by GitHub Actions._");
  lines.push("<!-- AUTO-DATA:END -->");

  return lines.join("\n");
}

const readmePath = "README.md";
const readme = await readFile(readmePath, "utf8");

if (!readme.includes("<!-- AUTO-DATA:START -->") || !readme.includes("<!-- AUTO-DATA:END -->")) {
  throw new Error("README markers AUTO-DATA:START/END not found.");
}

if (!readme.includes("<!-- FEATURED-PROJECTS:START -->") || !readme.includes("<!-- FEATURED-PROJECTS:END -->")) {
  throw new Error("README markers FEATURED-PROJECTS:START/END not found.");
}

async function fetchPin(pin) {
  try {
    return await gh(`/repos/${pin}`);
  } catch (error) {
    console.warn(`featured repo skipped: ${pin} (${error.message})`);
    return null;
  }
}

const [user, projectRepos, events] = await Promise.all([
  gh(`/users/${username}`),
  Promise.all(owners.map((owner) => getAllRepos(owner))).then((pages) => pages.flat()),
  gh(`/users/${username}/events/public?per_page=20`),
]);

const autoBlock = buildAutoSection({ user, repos: projectRepos, events });

const pinned = featuredPins.length
  ? (await Promise.all(featuredPins.map(fetchPin))).filter(Boolean)
  : [...projectRepos].sort((a, b) => {
      if ((b.stargazers_count || 0) !== (a.stargazers_count || 0)) {
        return (b.stargazers_count || 0) - (a.stargazers_count || 0);
      }
      return new Date(b.pushed_at) - new Date(a.pushed_at);
    });

const candidates = pinned
  .filter(showcaseRepo)
  .slice(0, featuredPins.length ? featuredPins.length : 3);

const featuredBlock = buildFeaturedProjectsSection(
  (await Promise.all(candidates.map(async (repo) => ((await hasCommits(repo)) ? repo : null)))).filter(Boolean)
);

let updatedReadme = readme.replace(/<!-- FEATURED-PROJECTS:START -->[\s\S]*?<!-- FEATURED-PROJECTS:END -->/, featuredBlock);
updatedReadme = updatedReadme.replace(/<!-- AUTO-DATA:START -->[\s\S]*?<!-- AUTO-DATA:END -->/, autoBlock);

if (updatedReadme !== readme) {
  await writeFile(readmePath, updatedReadme, "utf8");
  console.log("README auto-data section updated.");
} else {
  console.log("README auto-data section already up to date.");
}