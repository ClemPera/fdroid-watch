const DAY = 24 * 60 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/;

const GITLAB = "https://gitlab.com/api/v4";
const FDOID_PROJECT = 36528;
const DATA_FILE = "fdroid%2Ffdroiddata";
const FDOID_STATUS = "https://www.f-droid.org/repo/status";
const FDOID_PACKAGE_API = "https://f-droid.org/api/v1/packages";
const SHIELDS_JSON = "https://img.shields.io/badge/dynamic/json";
const FETCH_TIMEOUT = 8000;
const CYCLE_TIMEOUT = 6000;

const cache = new Map();

function metadataFileUrl(packageId) {
  return `${GITLAB}/projects/${DATA_FILE}/repository/files/metadata%2F${encodeURIComponent(packageId)}.yml/raw?ref=master`;
}

function metadataSourceUrl(packageId) {
  return `https://gitlab.com/fdroid/fdroiddata/-/blob/master/metadata/${packageId}.yml`;
}

function mrsByBranchUrl(packageId) {
  return `${GITLAB}/projects/${FDOID_PROJECT}/merge_requests?source_branch=${encodeURIComponent(packageId)}&state=all&per_page=20`;
}

function mrSearchUrl(query) {
  return `${GITLAB}/projects/${FDOID_PROJECT}/merge_requests?search=${encodeURIComponent(query)}&state=all&per_page=20`;
}

function pipelinesUrl(iid) {
  return `${GITLAB}/projects/${FDOID_PROJECT}/merge_requests/${iid}/pipelines`;
}

async function cachedJson(url) {
  if (cache.has(url)) return cache.get(url);
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  const data = await res.json();
  cache.set(url, data);
  return data;
}

async function fetchMetadata(packageId) {
  const url = metadataFileUrl(packageId);
  if (cache.has(url)) return cache.get(url);
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT) });
  } catch (err) {
    throw new Error(`Could not load metadata for ${packageId}.`, { cause: err });
  }
  if (res.status === 404) {
    cache.set(url, null);
    return null;
  }
  if (!res.ok) throw new Error(`Could not load metadata for ${packageId}.`);
  let text;
  try {
    text = await res.text();
  } catch (err) {
    throw new Error(`Could not load metadata for ${packageId}.`, { cause: err });
  }
  cache.set(url, text);
  return text;
}

function fetchMrs(packageId) {
  return cachedJson(mrsByBranchUrl(packageId));
}

function fetchMrsSearch(query) {
  return cachedJson(mrSearchUrl(query));
}

function fetchPipelines(iid) {
  return cachedJson(pipelinesUrl(iid));
}

function shieldsUrl(jsonUrl, query, cacheSeconds) {
  const base = `${SHIELDS_JSON}?url=${encodeURIComponent(jsonUrl)}&query=${encodeURIComponent(query)}`;
  return `${base}&label=v&cacheSeconds=${cacheSeconds}`;
}

function parseShieldsField(svg) {
  const m = String(svg ?? "").match(/<title>([^<]*)<\/title>/);
  const token = m ? m[1] : "";
  if (!token.startsWith("v: ")) return { value: null, retry: true, notFound: false };
  const value = token
    .slice(3)
    .trim()
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&");
  if (!value) return { value: null, retry: true, notFound: false };
  const lower = value.toLowerCase();
  if (lower === "no result") return { value: null, retry: false, notFound: false };
  if (lower === "404" || lower === "resource not found") {
    return { value: null, retry: false, notFound: true };
  }
  if (lower === "inaccessible" || lower === "invalid" || lower === "query not supported" || lower === "invalid properties") {
    return { value: null, retry: true, notFound: false };
  }
  return { value, retry: false, notFound: false };
}

function toEpochMs(value) {
  if (value == null) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

async function shieldsField(jsonUrl, query, cacheSeconds, timeoutMs, bust) {
  let url = shieldsUrl(jsonUrl, query, cacheSeconds);
  if (bust) url += `&_=${bust}`;
  if (cache.has(url)) return { value: cache.get(url), retry: false, notFound: false };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (res.status === 404) return { value: null, retry: false, notFound: true };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const parsed = parseShieldsField(await res.text());
    if (parsed.value != null) cache.set(url, parsed.value);
    return parsed;
  } finally {
    clearTimeout(timer);
  }
}

async function fieldsWithRetry(requests) {
  const settle = (outcome) =>
    outcome.status === "fulfilled"
      ? { ...outcome.value, threw: false }
      : { value: null, retry: true, notFound: false, threw: true };

  const first = await Promise.allSettled(
    requests.map(({ jsonUrl, query, cacheSeconds, timeoutMs }) =>
      shieldsField(jsonUrl, query, cacheSeconds, timeoutMs),
    ),
  );
  const results = first.map(settle);

  const retryIndexes = results.flatMap((result, i) => (result.retry ? [i] : []));
  if (retryIndexes.length) {
    const stamp = Date.now();
    const second = await Promise.allSettled(
      retryIndexes.map((i) => {
        const { jsonUrl, query, cacheSeconds, timeoutMs } = requests[i];
        return shieldsField(jsonUrl, query, cacheSeconds, timeoutMs, `${stamp}-${i}`);
      }),
    );
    second.forEach((outcome, j) => {
      results[retryIndexes[j]] = settle(outcome);
    });
  }
  return results;
}

async function fetchPublished(packageId) {
  const jsonUrl = `${FDOID_PACKAGE_API}/${encodeURIComponent(packageId)}`;
  const [nameResult, codeResult] = await fieldsWithRetry([
    { jsonUrl, query: "$.packages[0].versionName", cacheSeconds: 300, timeoutMs: FETCH_TIMEOUT },
    { jsonUrl, query: "$.suggestedVersionCode", cacheSeconds: 300, timeoutMs: FETCH_TIMEOUT },
  ]);
  const versionName = normalizeVersion(nameResult.value) || null;
  const code = codeResult.value == null ? null : Number(codeResult.value);
  return {
    versionName,
    versionCode: Number.isFinite(code) ? code : null,
    notFound: nameResult.notFound || codeResult.notFound,
    failed: nameResult.threw || nameResult.retry || codeResult.threw || codeResult.retry,
  };
}

async function fetchCycle() {
  const queries = [
    ["step", "running.json", "$.subcommand"],
    ["stepStart", "running.json", "$.startTimestamp"],
    ["stepEnd", "running.json", "$.endTimestamp"],
    ["lastDeployStart", "deploy.json", "$.startTimestamp"],
    ["lastDeploy", "deploy.json", "$.endTimestamp"],
    ["buildStart", "build.json", "$.startTimestamp"],
    ["buildEnd", "build.json", "$.endTimestamp"],
  ];
  const results = await fieldsWithRetry(
    queries.map(([, file, query]) => ({
      jsonUrl: `${FDOID_STATUS}/${file}`,
      query,
      cacheSeconds: 60,
      timeoutMs: CYCLE_TIMEOUT,
    })),
  );

  const values = {};
  let failed = 0;
  results.forEach((result, i) => {
    values[queries[i][0]] = result.value;
    if (result.threw || result.retry) failed += 1;
  });

  const buildStart = toEpochMs(values.buildStart);
  const buildEnd = toEpochMs(values.buildEnd);
  const cycle = {
    step: values.step ?? null,
    stepStart: toEpochMs(values.stepStart),
    stepEnd: toEpochMs(values.stepEnd),
    lastDeployStart: toEpochMs(values.lastDeployStart),
    lastDeploy: toEpochMs(values.lastDeploy),
    buildWindow: buildStart == null && buildEnd == null ? null : { start: buildStart, end: buildEnd },
    live: false,
    error: failed ? `${failed}/${queries.length} cycle queries failed` : null,
  };
  cycle.live =
    cycle.step != null ||
    cycle.stepStart != null ||
    cycle.stepEnd != null ||
    cycle.lastDeployStart != null ||
    cycle.lastDeploy != null ||
    cycle.buildWindow != null;
  return cycle;
}

function yamlField(yaml, key) {
  if (typeof yaml !== "string") return null;
  const m = yaml.match(new RegExp(`^${key}:[ \\t]*(.*)$`, "m"));
  if (!m) return null;
  return m[1].replace(/\s+#.*$/, "").trim().replace(/^["']|["']$/g, "");
}

function intYamlField(yaml, key) {
  const v = yamlField(yaml, key);
  if (!v) return null;
  const n = parseInt(v, 10);
  return Number.isNaN(n) ? null : n;
}

export function normalizeVersion(s) {
  return String(s ?? "").trim().replace(/^[vV]/, "");
}

function parseVersion(s) {
  const raw = normalizeVersion(s);
  const dash = raw.indexOf("-");
  const core = dash === -1 ? raw : raw.slice(0, dash);
  const pre = dash === -1 ? "" : raw.slice(dash + 1);
  const parts = core.split(".");
  if (!parts.length || parts.some((p) => !/^\d+$/.test(p))) return null;
  return { parts: parts.map(Number), pre };
}

export function compareVersion(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return null;
  const len = Math.max(pa.parts.length, pb.parts.length);
  for (let i = 0; i < len; i++) {
    const x = pa.parts[i] ?? 0;
    const y = pb.parts[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  if (pa.pre === pb.pre) return 0;
  if (!pa.pre) return 1;
  if (!pb.pre) return -1;
  return pa.pre < pb.pre ? -1 : 1;
}

export function parseMrTitle(title) {
  const m = String(title ?? "").match(/^bot:\s*Update\s+(.+?)\s+to\s+(\d+)\s*$/i);
  if (!m) return null;
  const versionCode = parseInt(m[2], 10);
  if (!Number.isFinite(versionCode)) return null;
  return { appName: m[1].trim(), versionCode };
}

function formatDate(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

function isBotMr(mr) {
  const labels = Array.isArray(mr?.labels) ? mr.labels : [];
  return labels.includes("fdroid-bot") || parseMrTitle(mr?.title) !== null;
}

function botMrEntries(mrs) {
  return (Array.isArray(mrs) ? mrs : [])
    .filter(isBotMr)
    .map((mr) => ({ mr, parsed: parseMrTitle(mr.title) }))
    .filter((x) => x.parsed);
}

function selectTarget(entries, currentVersionCode) {
  if (!entries.length) return null;
  if (currentVersionCode != null) {
    const exact = entries.find((x) => x.parsed.versionCode === currentVersionCode);
    if (exact) return exact;
  }
  return entries.reduce((best, x) => (x.parsed.versionCode > best.parsed.versionCode ? x : best));
}

function pickPipeline(pipelines) {
  if (!Array.isArray(pipelines) || !pipelines.length) return null;
  let best = pipelines[0];
  let bestT = Date.parse(best?.updated_at) || 0;
  for (const p of pipelines) {
    const t = Date.parse(p?.updated_at) || 0;
    if (t >= bestT) {
      best = p;
      bestT = t;
    }
  }
  return best;
}

function publishedInfo(packageApi) {
  const rawName = normalizeVersion(packageApi?.versionName);
  const rawCode = packageApi?.versionCode;
  const namePresent = rawName !== "";
  const codePresent = rawCode != null && rawCode !== "";
  const versionName = /^\d/.test(rawName) ? rawName : null;
  const n = codePresent ? Number(rawCode) : NaN;
  const versionCode = Number.isFinite(n) ? n : null;
  const unusable = (namePresent && versionName == null) || (codePresent && versionCode == null);
  return { versionName, versionCode, unusable };
}

function mrState(state) {
  if (state === "merged") return "merged";
  if (state === "closed") return "closed";
  return "pending";
}

export function deriveState(input) {
  const {
    packageId,
    metadataYaml = null,
    mrs = null,
    pipelinesByIid = null,
    packageApi = null,
    packageApiFailed = false,
    mrsFailed = false,
    cycle = null,
    now = Date.now(),
  } = input ?? {};

  const currentVersionName = yamlField(metadataYaml, "CurrentVersion");
  const currentVersionCode = intYamlField(metadataYaml, "CurrentVersionCode");
  const updateCheckMode = yamlField(metadataYaml, "UpdateCheckMode");
  const autoName = yamlField(metadataYaml, "AutoName");
  const repoUrl = yamlField(metadataYaml, "Repo");

  const entries = botMrEntries(mrs);
  const targetEntry = selectTarget(entries, currentVersionCode);
  const targetMr = targetEntry?.mr ?? null;
  const targetVersionCode = targetEntry?.parsed?.versionCode ?? currentVersionCode ?? null;
  const targetVersionName =
    targetVersionCode != null && targetVersionCode === currentVersionCode ? currentVersionName : null;
  const targetState = mrsFailed ? "unknown" : targetMr ? mrState(targetMr.state) : "pending";

  const newerOpenEntry = entries
    .filter((x) => x.mr.state === "opened" && targetVersionCode != null && x.parsed.versionCode > targetVersionCode)
    .reduce((best, x) => (best && best.parsed.versionCode >= x.parsed.versionCode ? best : x), null);
  const newerOpen = newerOpenEntry
    ? {
        versionCode: newerOpenEntry.parsed.versionCode,
        mrIid: newerOpenEntry.mr.iid ?? null,
        mrUrl: newerOpenEntry.mr.web_url ?? null,
      }
    : null;

  const { versionName: publishedName, versionCode: publishedCode, unusable: publishedUnusable } = publishedInfo(packageApi);
  const fallbackName = targetVersionName ?? currentVersionName;
  let publishStatus;
  if (publishedCode != null && targetVersionCode != null) {
    publishStatus =
      publishedCode === targetVersionCode ? "current" : publishedCode > targetVersionCode ? "newer" : "older";
  } else if (publishedName != null && fallbackName != null) {
    const cmp = compareVersion(publishedName, fallbackName);
    publishStatus = cmp == null ? "unknown" : cmp === 0 ? "current" : cmp > 0 ? "newer" : "older";
  } else if (publishedName == null && publishedCode == null) {
    publishStatus = packageApiFailed || publishedUnusable ? "unknown" : "missing";
  } else {
    publishStatus = "unknown";
  }

  const cycleOut = {
    step: cycle?.step ?? null,
    stepStart: cycle?.stepStart ?? null,
    stepEnd: cycle?.stepEnd ?? null,
    lastDeployStart: cycle?.lastDeployStart ?? null,
    lastDeploy: cycle?.lastDeploy ?? null,
    buildWindow: cycle?.buildWindow ?? null,
    live: cycle?.live === true,
    error: cycle?.error ?? null,
  };
  const cycleLive = cycleOut.live;
  const stepStart = cycleOut.stepStart;
  const stepEnd = cycleOut.stepEnd;
  const buildWindow = cycleOut.buildWindow;
  const lastDeployStart = cycleOut.lastDeployStart;
  const lastDeploy = cycleOut.lastDeploy;
  const runInProgress =
    cycleOut.step === "build" &&
    stepStart != null &&
    stepEnd == null &&
    stepStart <= now &&
    now - stepStart < 7 * DAY;

  const packageUrl = `https://f-droid.org/packages/${packageId}/`;
  const app = {
    packageId,
    name: autoName || packageId,
    metadataUrl: metadataSourceUrl(packageId),
    packageUrl,
    repoUrl: repoUrl || null,
  };
  const target = {
    versionCode: targetVersionCode,
    versionName: targetVersionName,
    mrIid: targetMr?.iid ?? null,
    mrUrl: targetMr?.web_url ?? null,
    state: targetState,
    newerOpen,
  };
  const publish = { versionName: publishedName, versionCode: publishedCode, status: publishStatus };

  const stages = [];

  if (mrsFailed) {
    stages.push({
      id: "mr",
      label: "Bot merge request",
      state: "unknown",
      at: null,
      note: "could not load merge requests",
      link: null,
    });
  } else if (targetMr) {
    stages.push({
      id: "mr",
      label: "Bot merge request",
      state: "done",
      at: Date.parse(targetMr.created_at) || null,
      note: `code ${targetVersionCode} ${targetMr.state}`,
      link: targetMr.web_url ?? null,
    });
  } else {
    const mode = (updateCheckMode || "").trim();
    const listing = /^(none|static)$/i.test(mode);
    stages.push({
      id: "mr",
      label: "Bot merge request",
      state: "pending",
      at: null,
      note: listing ? "updates are not detected from tags" : "bot has not opened one",
      link: null,
    });
  }

  const pipeline = targetMr ? pickPipeline(pipelinesByIid?.[targetMr.iid]) : null;
  if (mrsFailed) {
    stages.push({
      id: "checks",
      label: "Metadata checks",
      state: "unknown",
      at: null,
      note: "could not load merge requests",
      link: null,
    });
  } else if (!targetMr) {
    stages.push({ id: "checks", label: "Metadata checks", state: "pending", at: null, note: null, link: null });
  } else if (!pipeline) {
    stages.push({
      id: "checks",
      label: "Metadata checks",
      state: "unknown",
      at: null,
      note: "pipeline unavailable",
      link: targetMr.web_url ?? null,
    });
  } else {
    const ps = String(pipeline.status ?? "").toLowerCase();
    const checkState =
      ps === "success"
        ? "done"
        : ps === "failed" || ps === "canceled"
          ? "failed"
          : ["running", "pending", "created"].includes(ps)
            ? "active"
            : "pending";
    stages.push({
      id: "checks",
      label: "Metadata checks",
      state: checkState,
      at: Date.parse(pipeline.updated_at) || null,
      note: `pipeline ${ps}`,
      link: targetMr.web_url ?? null,
    });
  }

  if (mrsFailed) {
    stages.push({
      id: "merged",
      label: "Merged",
      state: "unknown",
      at: null,
      note: "could not load merge requests",
      link: null,
    });
  } else if (!targetMr) {
    stages.push({ id: "merged", label: "Merged", state: "pending", at: null, note: null, link: null });
  } else if (targetState === "merged") {
    stages.push({
      id: "merged",
      label: "Merged",
      state: "done",
      at: Date.parse(targetMr.merged_at) || null,
      note: null,
      link: targetMr.web_url ?? null,
    });
  } else if (targetState === "closed") {
    stages.push({ id: "merged", label: "Merged", state: "failed", at: null, note: "MR closed without merge", link: targetMr.web_url ?? null });
  } else {
    stages.push({
      id: "merged",
      label: "Merged",
      state: "active",
      at: null,
      note: "open, waiting for merge",
      link: targetMr.web_url ?? null,
    });
  }

  let buildNote;
  if (!cycleLive) {
    buildNote = "no live data, open the build monitor";
  } else {
    const base =
      runInProgress && stepStart != null
        ? `build run in progress since ${formatDate(stepStart)} (UTC)`
        : buildWindow?.end != null
          ? `last build run ended ${formatDate(buildWindow.end)} (UTC)`
          : "no live data, open the build monitor";
    buildNote = `${base}; the build server does not list which apps a run included.`;
  }
  stages.push({
    id: "build",
    label: "Build",
    state: "unknown",
    at: null,
    note: buildNote,
    link: "https://monitor.f-droid.org/builds/running",
  });

  const targetVersion = target.versionName ?? (target.versionCode != null ? String(target.versionCode) : "target");
  const publishedVersion = publish.versionName ?? (publish.versionCode != null ? String(publish.versionCode) : "unknown");
  if (targetState !== "merged") {
    stages.push({ id: "published", label: "Published", state: "pending", at: null, note: "not merged yet", link: packageUrl });
  } else if (publishStatus === "current") {
    stages.push({
      id: "published",
      label: "Published",
      state: "done",
      at: null,
      note: `${targetVersion} is on F-Droid`,
      link: packageUrl,
    });
  } else if (publishStatus === "older") {
    stages.push({
      id: "published",
      label: "Published",
      state: "active",
      at: null,
      note: `now ${publishedVersion}, target ${targetVersion}`,
      link: packageUrl,
    });
  } else if (publishStatus === "newer") {
    stages.push({
      id: "published",
      label: "Published",
      state: "done",
      at: null,
      note: `published ${publishedVersion} is newer than target ${targetVersion}`,
      link: packageUrl,
    });
  } else if (publishStatus === "unknown") {
    stages.push({
      id: "published",
      label: "Published",
      state: "active",
      at: null,
      note: packageApiFailed ? "could not load the published version" : "published version could not be compared",
      link: packageUrl,
    });
  } else {
    stages.push({
      id: "published",
      label: "Published",
      state: "pending",
      at: null,
      note: `target ${targetVersion} is not published yet`,
      link: packageUrl,
    });
  }

  const runMs =
    buildWindow?.start != null && buildWindow?.end != null
      ? Math.max(0, buildWindow.end - buildWindow.start)
      : cycleOut.step === "build" && stepStart != null && stepEnd != null
        ? Math.max(0, stepEnd - stepStart)
        : null;
  const deployMs = lastDeployStart != null && lastDeploy != null ? Math.max(0, lastDeploy - lastDeployStart) : null;
  const deployDelta = deployMs ?? 0;
  const mergedAt = targetMr?.merged_at ? Date.parse(targetMr.merged_at) : null;
  const superseded = publishStatus === "current" || publishStatus === "newer";

  let rawExpected = null;
  let basis = "unknown";
  if (!superseded && deployMs != null && targetState === "merged" && mergedAt != null && runMs != null) {
    if (runInProgress) {
      rawExpected =
        mergedAt <= stepStart
          ? stepStart + runMs + deployDelta
          : stepStart + runMs + deployDelta + runMs + deployDelta;
    } else if (buildWindow && buildWindow.end != null && (lastDeploy == null || lastDeploy < buildWindow.end)) {
      rawExpected =
        mergedAt <= buildWindow.start
          ? buildWindow.end + deployDelta
          : buildWindow.end + deployDelta + runMs + deployDelta;
    } else {
      rawExpected = now + runMs + deployDelta;
    }
    basis = "live-cycle";
  }
  const overdue = rawExpected != null && now > rawExpected + DAY && !superseded;
  const expected = overdue
    ? rawExpected
    : rawExpected == null
      ? null
      : Math.max(rawExpected, mergedAt + 12 * HOUR, now + HOUR);
  const missedLastRun = runInProgress
    ? mergedAt != null && mergedAt > stepStart
    : buildWindow?.start != null && mergedAt != null && mergedAt > buildWindow.start;

  return {
    app,
    target,
    publish,
    stages,
    cycle: cycleOut,
    eta: { expected, basis, overdue, missedLastRun, runInProgress, runMs, deployMs },
    meta: { fetchedAt: now },
  };
}

function collectPackageTokens(mrs) {
  const set = new Set();
  for (const mr of Array.isArray(mrs) ? mrs : []) {
    const desc = String(mr?.description ?? "");
    const re = new RegExp("~([A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)+)", "g");
    let m;
    while ((m = re.exec(desc)) !== null) set.add(m[1]);
  }
  return [...set];
}

export async function resolveApp(query) {
  const q = String(query ?? "").trim();
  if (!q) throw new Error("Enter an app id or app name.");

  if (APP_ID_RE.test(q)) {
    const metadata = await fetchMetadata(q).catch(() => null);
    return { packageId: q, name: yamlField(metadata, "AutoName") || q };
  }

  const mrs = await fetchMrsSearch(q).catch(() => null);
  const candidates = collectPackageTokens(mrs);
  let packageId;
  if (candidates.length === 0) {
    throw new Error(`Could not resolve "${q}" to an F-Droid app id. Try the full id, for example com.example.app.`);
  } else if (candidates.length === 1) {
    [packageId] = candidates;
  } else if (candidates.includes(q)) {
    packageId = q;
  } else {
    throw new Error(`Multiple apps match "${q}": ${candidates.join(", ")}. Enter the full app id.`);
  }

  const metadata = await fetchMetadata(packageId).catch(() => null);
  return { packageId, name: yamlField(metadata, "AutoName") || packageId };
}

export async function loadApp(query) {
  const resolved = await resolveApp(query);
  const { packageId } = resolved;

  const metadataYaml = await fetchMetadata(packageId);

  const [mrsResult, published, cycle] = await Promise.all([
    fetchMrs(packageId).then((value) => ({ ok: true, value })).catch(() => ({ ok: false, value: [] })),
    fetchPublished(packageId).catch(() => ({ versionName: null, versionCode: null, notFound: false, failed: true })),
    fetchCycle().catch(() => null),
  ]);

  const mrs = mrsResult.value;
  const mrsFailed = !mrsResult.ok;

  if (metadataYaml === null && !mrsFailed && mrs.length === 0 && published.notFound) {
    throw new Error(`App ${packageId} not found in fdroiddata.`);
  }

  const targetEntry = selectTarget(botMrEntries(mrs), intYamlField(metadataYaml, "CurrentVersionCode"));
  const pipelinesByIid = {};
  if (targetEntry) {
    pipelinesByIid[targetEntry.mr.iid] = await fetchPipelines(targetEntry.mr.iid).catch(() => null);
  }

  return deriveState({
    packageId,
    metadataYaml,
    mrs,
    mrsFailed,
    pipelinesByIid,
    packageApi: { versionName: published.versionName, versionCode: published.versionCode },
    packageApiFailed: published.failed,
    cycle,
    now: Date.now(),
  });
}
