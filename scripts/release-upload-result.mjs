export const deploymentIdPattern = /^dpl_[A-Za-z0-9]{1,80}$(?![\s\S])/;
const hostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/i;

export function deploymentHost(value) {
  if (typeof value !== "string" || value !== value.trim()) return undefined;
  const match = /^(?:https:\/\/)?([a-z0-9-]+\.vercel\.app)\/?$/i.exec(value);
  return match && hostnamePattern.test(match[1]) ? match[1].toLowerCase() : undefined;
}

export function readUploadResult(result) {
  const ids = new Set();
  const hosts = new Set();
  function record(value) {
    if (!value || typeof value !== "object") return;
    if (typeof value.id === "string" && deploymentIdPattern.test(value.id)) ids.add(value.id);
    const host = deploymentHost(value.url);
    if (host) hosts.add(host);
  }
  function readJson(line) {
    try {
      const value = JSON.parse(line);
      record(value);
      record(value?.deployment);
    } catch { /* Incomplete JSON is not independent deployment evidence. */ }
  }
  const stdout = typeof result.stdout === "string" ? result.stdout.trim() : "";
  if (stdout) {
    readJson(stdout);
    for (const line of stdout.split(/\r?\n/)) {
      const text = line.trim();
      if (text.startsWith("{") && text.endsWith("}")) readJson(text);
      if (text.startsWith("https://")) {
        const host = deploymentHost(text);
        if (host) hosts.add(host);
      }
    }
  }
  // Only accept an exact, labelled deployment URL. Ignore arbitrary log
  // fragments, console links, queries and stderr IDs.
  for (const line of (typeof result.stderr === "string" ? result.stderr : "").split(/\r?\n/)) {
    const match = /^(?:Production|Deployment): (https:\/\/[^\s]+)$/.exec(line.trim());
    const host = deploymentHost(match?.[1]);
    if (host) hosts.add(host);
  }

  const code = result.error?.code;
  const didNotStart = (result.pid === 0 || result.pid === undefined) &&
    ["ENOENT", "EACCES", "ENOEXEC"].includes(code) && !ids.size && !hosts.size;
  let issue;
  if (didNotStart) issue = `CLI could not start (${code}).`;
  else if (code === "ETIMEDOUT") issue = "CLI timed out.";
  else if (code === "ENOBUFS") issue = "CLI exceeded its output limit.";
  else if (result.error || result.signal) issue = "CLI execution was interrupted.";
  else if (result.status !== 0) {
    issue = Number.isInteger(result.status) && result.status >= 1 && result.status <= 255
      ? `CLI exited with code ${result.status}.` : "CLI did not report a successful exit.";
  }
  return {
    id: ids.size === 1 ? [...ids][0] : undefined,
    host: hosts.size === 1 ? [...hosts][0] : undefined,
    ambiguous: ids.size > 1 || hosts.size > 1,
    references: [...ids, ...hosts].slice(0, 4),
    didNotStart,
    issue,
  };
}
