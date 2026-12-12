const DAY = 86_400_000;
const HOUR = 3_600_000;
const CACHE_KEY = "fdroid-watch:v2";
const SVG_NS = "http://www.w3.org/2000/svg";
const MONITOR = "https://monitor.f-droid.org/builds/running";
const STATE_WORD = { done: "done", active: "in progress", pending: "waiting", failed: "failed", unknown: "no data" };
const BUILD_CAVEAT = "The build server does not say which apps a run included.";

const params = new URLSearchParams(location.search);
const form = document.getElementById("search-form");
const input = document.getElementById("app-query");
const results = document.getElementById("results");
const searchMeta = document.getElementById("search-meta");
const footerMeta = document.getElementById("footer-meta");
const packageLink = document.getElementById("link-package");
const metadataLink = document.getElementById("link-metadata");
const isMock = params.has("mock");
let lastQuery = "";
let seq = 0;

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === "text") node.textContent = String(value);
    else if (key === "class") node.className = value;
    else if (key.startsWith("on") && typeof value === "function") node.addEventListener(key.slice(2).toLowerCase(), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function safeUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(String(value), location.href);
    return ["http:", "https:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function link(label, url, attrs = {}) {
  const href = safeUrl(url);
  return href ? el("a", { rel: "noopener", ...attrs, href, text: label }) : null;
}

function checkIcon() {
  const svg = document.createElementNS(SVG_NS, "svg");
  const path = document.createElementNS(SVG_NS, "path");
  const set = (node, attrs) => { for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value); };
  set(svg, { viewBox: "0 0 10 10", width: "8", height: "8", "aria-hidden": "true" });
  set(path, { d: "M1.6 5.3 3.9 7.6 8.4 2.4", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round" });
  svg.append(path);
  return svg;
}

function relative(ts) {
  if (!Number.isFinite(ts)) return "";
  const diff = ts - Date.now();
  const abs = Math.abs(diff);
  if (abs < 45_000) return "just now";
  for (const [ms, unit] of [[DAY, "d"], [HOUR, "h"], [60_000, "min"]]) {
    if (abs >= ms) {
      const value = Math.round(abs / ms);
      return diff < 0 ? `${value} ${unit} ago` : `in ${value} ${unit}`;
    }
  }
  return "just now";
}

function absolute(ts) {
  return new Date(ts).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function fmtDate(ts, withYear = false) {
  const opts = { month: "short", day: "numeric", ...(withYear ? { year: "numeric" } : {}) };
  return new Date(ts).toLocaleDateString(undefined, opts);
}

function fmtDuration(ms) {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h >= 10 || m === 0 ? `${h} h` : `${h} h ${m} min`;
}

function setBusy(busy) {
  results.setAttribute("aria-busy", busy ? "true" : "false");
}

function showEmpty() {
  results.classList.remove("is-loading");
  setBusy(false);
  searchMeta.textContent = "";
  results.replaceChildren(el("section", { class: "state" },
    el("h2", { class: "state__title", text: "Nothing checked yet" }),
    el("p", { class: "state__body", text: "Enter an app id or name above, then press Check. The first lookup takes a moment." })));
}

function skeleton(query) {
  const rows = Array.from({ length: 5 }, () => el("div", { class: "sk-row" },
    el("span", { class: "sk-dot" }),
    el("div", { class: "sk-lines" },
      el("span", { class: "sk sk--label" }),
      el("span", { class: "sk sk--time" }))));
  return el("div", { class: "loading" },
    el("p", { class: "loading-line", text: `Checking ${query}…` }),
    el("div", { class: "skeleton", "aria-hidden": "true" },
      el("span", { class: "sk sk--title" }),
      el("div", { class: "sk-rows" }, rows),
      el("span", { class: "sk sk--eta" })));
}

function showLoading(query) {
  setBusy(true);
  if (results.querySelector(".report")) {
    results.classList.add("is-loading");
    results.querySelector(".loading-line")?.remove();
    results.prepend(el("p", { class: "loading-line", text: `Checking ${query}…` }));
  } else {
    results.classList.remove("is-loading");
    results.replaceChildren(skeleton(query));
  }
}

function classify(err) {
  const message = String(err?.message ?? err ?? "");
  if (/not found|no app|no package|unknown app|fdroiddata/i.test(message)) return "notfound";
  if (/fetch|network|offline|connection|timeout|dns|load failed/i.test(message)) return "network";
  return "unknown";
}

function showError(err, query) {
  results.classList.remove("is-loading");
  setBusy(false);
  searchMeta.textContent = "";
  const kind = classify(err);
  const title = kind === "notfound" ? "App not found in fdroiddata"
    : kind === "network" ? "Couldn’t reach the data" : "Couldn’t check this app";
  const body = kind === "network"
    ? "The request to F-Droid didn’t complete. Check your connection, then try again."
    : String(err?.message || "Something went wrong.");
  const section = el("section", { class: "state" },
    el("h2", { class: "state__title", text: title }),
    el("p", { class: "state__body", text: body }));
  if (kind === "notfound") {
    section.append(el("p", { class: "state__hint", text: `Checked “${query}”. Try the package id, like com.example.app.` }));
  } else {
    section.append(el("p", { class: "state__actions" },
      el("button", { class: "btn--quiet", type: "button", onClick: () => lookup(lastQuery) }, "Try again")));
  }
  results.replaceChildren(section);
}

function releaseHeader(state) {
  const { app, target } = state;
  const open = target.newerOpen;
  const head = el("header", { class: "release" },
    el("div", { class: "release__row" },
      el("div", {}, el("h2", { class: "release__name", text: app.name || app.packageId })),
      el("p", { class: "release__version" },
        el("span", { text: target.versionName ? `v${target.versionName}` : "version unknown" }),
        Number.isFinite(target.versionCode) ? el("span", { text: `code ${target.versionCode}` }) : null)));
  if (open && Number.isFinite(open.versionCode)) {
    const href = safeUrl(open.mrUrl);
    const ref = Number.isFinite(open.mrIid) ? `!${open.mrIid}` : "merge request";
    const note = el("p", { class: "release__note" }, `code ${open.versionCode} has an open merge request `);
    note.append(href ? el("a", { rel: "noopener", href, text: ref }) : document.createTextNode(ref), ".");
    head.append(note);
  }
  return head;
}

function buildLine(cycle, eta) {
  if (eta?.runInProgress && Number.isFinite(cycle?.stepStart)) return `${absolute(cycle.stepStart)} – now`;
  const win = cycle?.buildWindow;
  if (Number.isFinite(win?.start) && Number.isFinite(win?.end)) return `${absolute(win.start)} – ${absolute(win.end)}`;
  if (Number.isFinite(win?.start)) return `started ${absolute(win.start)}`;
  if (Number.isFinite(win?.end)) return `ended ${absolute(win.end)}`;
  return null;
}

function buildNote(state) {
  const { eta, cycle, target } = state;
  const merged = target?.state === "merged";
  if (!eta?.runInProgress && !Number.isFinite(cycle?.buildWindow?.start)) return BUILD_CAVEAT;
  if (eta.runInProgress) {
    if (!merged) return `A build run is in progress. ${BUILD_CAVEAT}`;
    if (eta.missedLastRun) return `Your merge landed after the current build run started, so this version waits for the next run. ${BUILD_CAVEAT}`;
    return `The current build run started after your merge, so it can include this version. ${BUILD_CAVEAT}`;
  }
  if (!merged) return `No build is running right now. ${BUILD_CAVEAT}`;
  if (eta.missedLastRun) return `Your merge landed after the last build run started, so this version waits for the next run. ${BUILD_CAVEAT}`;
  return `The last build run started after your merge, so it was the first run that could include this version. ${BUILD_CAVEAT}`;
}

function stageItem(stage, state) {
  const stageState = STATE_WORD[stage.state] ? stage.state : "unknown";
  const live = stage.id === "build" && state.cycle?.live === true;
  const dot = el("span", { class: "stage__dot", "aria-hidden": "true" },
    stageState === "done" ? checkIcon() : stageState === "failed" ? el("span", { class: "stage__x", text: "×" }) : null);
  const head = el("div", { class: "stage__head" }, el("h3", { class: "stage__label", text: stage.label }));
  if (stage.id === "build") head.append(el("span", { class: "stage__tag", text: live ? "build server" : "no live feed" }));
  head.append(el("span", { class: "stage__state", text: live ? "unconfirmed" : STATE_WORD[stageState] }));

  const body = el("div", { class: "stage__body" }, head);
  const line = live ? buildLine(state.cycle, state.eta) : null;
  if (line) body.append(el("p", { class: "stage__time", text: line }));
  else if (Number.isFinite(stage.at)) {
    body.append(el("p", { class: "stage__time" },
      el("span", { text: relative(stage.at) }),
      el("span", { class: "stage__sep", text: " · " }),
      el("span", { class: "stage__abs", text: absolute(stage.at) })));
  }
  const note = stage.id === "build"
    ? (live ? buildNote(state) : "F-Droid doesn’t expose live build progress, so this stage can’t be confirmed.")
    : stage.note;
  if (note) body.append(el("p", { class: "stage__note", text: note }));
  const stageUrl = stage.id === "build" ? MONITOR : stage.link;
  const href = safeUrl(stageUrl);
  if (href) body.append(el("a", { class: "stage__link", href, rel: "noopener", "aria-label": `Open ${stage.label}` }, "open ↗"));
  return el("li", {
    class: "stage",
    "data-state": stageState,
    "data-id": stage.id,
  }, el("span", { class: "stage__rail", "aria-hidden": "true" }, dot), body);
}

function stagesView(state) {
  return el("section", { class: "progress", "aria-labelledby": "progress-label" },
    el("h2", { class: "eyebrow", id: "progress-label", text: "Release pipeline" }),
    el("ol", { class: "stages" }, (state.stages ?? []).map((stage) => stageItem(stage, state))));
}

function etaView(state) {
  const { eta, app, publish, target } = state;
  const section = el("section", { class: "eta", "aria-labelledby": "eta-label" },
    el("h2", { class: "eyebrow", id: "eta-label", text: "Estimated publish" }));
  const plain = (value, basis, links = []) => {
    section.append(el("p", { class: "eta__value eta__value--plain", text: value }),
      el("p", { class: "eta__basis", text: basis }));
    if (links.length) section.append(el("p", { class: "eta__links" }, links));
    return section;
  };
  if (publish?.status === "current") {
    const version = target?.versionName;
    const base = version ? `v${version} is on F-Droid.` : "The current version is on F-Droid.";
    const newer = target?.newerOpen ? ` code ${target.newerOpen.versionCode} has an open merge request.` : "";
    return plain("Published", base + newer);
  }
  if (publish?.status === "newer") {
    return plain("Published", "The published version is newer than the target.");
  }
  if (target?.state !== "merged") {
    const mrStage = (state.stages ?? []).find((x) => x.id === "mr");
    if (mrStage?.state === "unknown") {
      const url = `https://gitlab.com/fdroid/fdroiddata/-/merge_requests?scope=all&state=all&source_branch=${encodeURIComponent(app.packageId)}`;
      return plain("No estimate yet", "The merge requests could not be loaded right now.",
        [link("merge requests", url, { class: "text-link" })]);
    }
    return plain("Waiting for merge", "Nothing is built until the bot MR is merged.");
  }
  if (eta?.basis !== "live-cycle" || !Number.isFinite(eta.expected)) {
    return plain("No estimate yet", "No live build cycle is available right now.",
      [link("build monitor", MONITOR, { class: "text-link" })]);
  }
  if (eta.overdue) {
    return plain("Overdue", "the expected deploy has passed. Check the build monitor.",
      [link("build monitor", MONITOR, { class: "text-link" }), link("package page", app.packageUrl, { class: "text-link" })]);
  }
  const withYear = new Date(eta.expected).getFullYear() !== new Date().getFullYear();
  const run = Number.isFinite(eta.runMs) ? `${fmtDuration(eta.runMs)} build` : "build";
  const deploy = eta.deployMs > 0 ? `, ${fmtDuration(eta.deployMs)} deploy` : "";
  const context = eta.runInProgress && !eta.missedLastRun
    ? "The current build run started after your merge, so it can include this version."
    : eta.missedLastRun ? "Your merge landed after the current build run started, so this version waits for the next run." : null;
  section.append(
    el("p", { class: "eta__value", text: `~${fmtDate(eta.expected, withYear)}` }),
    el("p", { class: "eta__basis", text: `rough estimate from the current build cycle: ${run}${deploy}.` }));
  if (context) section.append(el("p", { class: "eta__context", text: context }));
  return section;
}

function timeTicks(start, end) {
  const span = end - start;
  const step = [6 * HOUR, 12 * HOUR, DAY, 2 * DAY, 3 * DAY, 7 * DAY].find((s) => span / s <= 4) ?? 7 * DAY;
  const anchor = new Date(start);
  anchor.setHours(0, 0, 0, 0);
  let t = anchor.getTime();
  while (t < start) t += step;
  const ticks = [];
  for (; t <= end && ticks.length < 6; t += step) ticks.push(t);
  if (!ticks.length || ticks[0] - start > step / 2) ticks.unshift(start);
  if (end - ticks[ticks.length - 1] > step / 2) ticks.push(end);
  return ticks;
}

function cycleView(state) {
  const { cycle, eta } = state;
  const win = cycle?.buildWindow;
  const section = el("section", { class: "cycle", "aria-labelledby": "cycle-label" },
    el("h2", { class: "eyebrow", id: "cycle-label", text: "Current cycle" }));
  if (!cycle?.live || !Number.isFinite(win?.start) || !Number.isFinite(win?.end)) {
    section.append(
      el("p", { class: "cycle__empty", text: "No live cycle data." }),
      el("p", { class: "cycle__links" }, link("build monitor", MONITOR, { class: "text-link" })));
    return section;
  }
  const now = Date.now();
  const bars = [{ lane: 0, kind: "build", label: "last build", start: win.start, end: win.end }];
  if (eta?.runInProgress && Number.isFinite(cycle.stepStart)) {
    bars.push({ lane: 0, kind: "build current", label: "current build", start: cycle.stepStart, end: now });
  }
  if (Number.isFinite(cycle.lastDeployStart) && Number.isFinite(cycle.lastDeploy)) {
    bars.push({ lane: 1, kind: "deploy", label: "last deploy", start: cycle.lastDeployStart, end: cycle.lastDeploy });
  }
  const markAt = !eta?.overdue && Number.isFinite(eta?.expected) && eta.expected > now ? eta.expected : null;
  const times = [win.start, win.end, now, ...bars.flatMap((bar) => [bar.start, bar.end])];
  if (markAt != null) times.push(markAt);
  const pad = Math.max((Math.max(...times) - Math.min(...times)) * 0.04, HOUR);
  const start = Math.min(...times) - pad;
  const end = Math.max(...times) + pad;
  const span = end - start;
  const pos = (ts) => Math.min(99.8, Math.max(0.2, ((ts - start) / span) * 100));

  const parts = bars.map((bar) => `${bar.label} ${absolute(bar.start)} to ${absolute(bar.end)}`);
  if (markAt != null) parts.push(`estimated publish ${absolute(markAt)}`);
  const plot = el("div", { class: "cycle__plot", role: "group", "aria-label": `Live cycle. ${parts.join("; ")}.` });
  for (const bar of bars) {
    if (!(bar.end > bar.start)) continue;
    const left = pos(bar.start);
    const width = Math.max(pos(bar.end) - left, 0.4);
    const kind = bar.kind.startsWith("build") ? "build" : "deploy";
    plot.append(el("span", {
      class: `cycle__bar cycle__bar--${kind}${bar.kind === "build current" ? " cycle__bar--current" : ""}`,
      "data-lane": String(bar.lane),
      style: `left:${left.toFixed(2)}%;width:${width.toFixed(2)}%`,
      role: "img",
      title: `${bar.label}: ${absolute(bar.start)} – ${absolute(bar.end)}`,
      "aria-label": `${bar.label}: ${absolute(bar.start)} to ${absolute(bar.end)}`,
    }));
  }
  if (markAt != null) {
    const left = pos(markAt);
    const side = left > 70 ? "end" : left < 30 ? "start" : "mid";
    plot.append(el("span", {
      class: "cycle__est",
      "data-side": side,
      style: `left:${left.toFixed(2)}%`,
      role: "img",
      title: `estimated publish ${absolute(markAt)}`,
      "aria-label": `estimated publish ${absolute(markAt)}`,
    }, el("span", { class: "cycle__est-label", text: "est. publish" })));
  }
  const axis = el("div", { class: "cycle__axis", "aria-hidden": "true" });
  let lastLabel = "";
  for (const ts of timeTicks(start, end)) {
    const label = span > 2 * DAY ? fmtDate(ts)
      : new Date(ts).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric" });
    if (label === lastLabel) continue;
    lastLabel = label;
    axis.append(el("span", { class: "cycle__tick", style: `left:${pos(ts).toFixed(2)}%` },
      el("span", { class: "cycle__tick-label", text: label })));
  }
  section.append(el("div", { class: "cycle__chart" },
    el("div", { class: "cycle__labels", "aria-hidden": "true" },
      el("span", { class: "cycle__lane-label", text: "build" }),
      el("span", { class: "cycle__lane-label", text: "deploy" })),
    plot, axis));
  return section;
}

function setFooter(state) {
  for (const [anchor, url] of [[packageLink, state.app.packageUrl], [metadataLink, state.app.metadataUrl]]) {
    const href = safeUrl(url);
    anchor.hidden = !href;
    if (href) anchor.href = href;
  }
  footerMeta.textContent = Number.isFinite(state.meta?.fetchedAt) ? `live data fetched ${relative(state.meta.fetchedAt)}` : "";
}

function renderState(state, { persist = true } = {}) {
  results.classList.remove("is-loading");
  setBusy(false);
  lastQuery = state.app.packageId;
  searchMeta.textContent = state.app.packageId;
  document.title = `${state.app.name || state.app.packageId} · fdroid-watch`;
  if (persist) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ query: state.app.packageId, state, savedAt: Date.now() }));
    } catch {
      // Storage can be unavailable or full; the page still works without it.
    }
  }
  setFooter(state);
  results.replaceChildren(el("div", { class: "report" },
    releaseHeader(state), stagesView(state), etaView(state), cycleView(state)));
}

let core = null;
let coreAttempt = 0;
async function getCore() {
  try {
    core ??= await import(coreAttempt ? `./core.js?retry=${coreAttempt}` : "./core.js");
    return core;
  } catch (err) {
    coreAttempt++;
    throw err;
  }
}

async function lookup(query, { background = false } = {}) {
  if (isMock) {
    runMock(params.get("mock"));
    return;
  }
  const q = String(query ?? "").trim();
  if (!q) {
    input.focus();
    return;
  }
  lastQuery = q;
  const id = ++seq;
  if (!background) {
    searchMeta.textContent = "";
    showLoading(q);
  }
  try {
    const state = await (await getCore()).loadApp(q);
    if (id !== seq) return;
    renderState(state);
  } catch (err) {
    if (id !== seq) return;
    if (background && results.querySelector(".report")) {
      searchMeta.textContent = `${q} · saved copy, refresh failed`;
      setBusy(false);
      return;
    }
    showError(err, q);
  }
}

function restore() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
  } catch {
    saved = null;
  }
  const state = saved?.state;
  if (!state?.app?.packageId) {
    showEmpty();
    return;
  }
  input.value = state.app.packageId;
  renderState(state, { persist: false });
  lookup(state.app.packageId, { background: true });
}

function runMock(variant) {
  const v = variant || "1";
  const query = input.value.trim() || "com.example.app";
  if (v === "loading") showLoading(query);
  else if (v === "notfound") showError(new Error(`No app found in fdroiddata for “${query}”.`), query);
  else if (v === "network") showError(new Error("Failed to fetch"), query);
  else if (v === "empty") showEmpty();
  else renderState(mockState(v), { persist: false });
}

function devBar() {
  const variants = [["1", "success"], ["published", "published"], ["newer", "newer"], ["missed", "missed run"], ["overdue", "overdue"], ["unknown", "no cycle"], ["mrfail", "mr failed"], ["notfound", "not found"], ["network", "network"], ["loading", "loading"], ["empty", "empty"]];
  const current = params.get("mock") || "1";
  const bar = el("div", { class: "devbar", role: "note" },
    el("strong", { text: "Mock mode" }), " · fake data, core.js is never loaded. Variants: ");
  variants.forEach(([value, label], index) => {
    const anchor = link(label, `?mock=${value}`, { "aria-current": current === value ? "page" : null });
    if (anchor) bar.append(anchor);
    if (index < variants.length - 1) bar.append(" · ");
  });
  document.querySelector(".page").prepend(bar);
}

function mockState(variant) {
  const at = (iso) => Date.parse(iso);
  const missed = variant === "missed";
  const overdue = variant === "overdue";
  const noCycle = variant === "unknown";
  const now = Date.now();
  const mrUrl = "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/2150";
  const packageUrl = "https://f-droid.org/packages/com.nooto.app/";
  const mergedAt = missed ? at("2026-12-10T22:30:00Z") : at("2026-12-10T06:43:17Z");
  const runInProgress = !noCycle && !overdue;
  const cycle = noCycle
    ? { step: null, stepStart: null, stepEnd: null, lastDeployStart: null, lastDeploy: null, buildWindow: null, live: false, error: "cycle queries failed" }
    : {
        step: "build",
        stepStart: at("2026-12-10T20:58:18Z"),
        stepEnd: runInProgress ? null : at("2026-12-11T02:36:00Z"),
        lastDeployStart: at("2026-12-10T18:12:04Z"),
        lastDeploy: at("2026-12-10T20:57:47Z"),
        buildWindow: { start: at("2026-12-07T21:46:35Z"), end: at("2026-12-10T03:03:20Z") },
        live: true,
        error: null,
      };
  const eta = noCycle
    ? { expected: null, basis: "unknown", overdue: false, missedLastRun: false, runInProgress: false, runMs: null, deployMs: 0 }
    : {
        expected: at(overdue ? "2026-12-09T05:00:00Z" : "2026-12-13T05:00:00Z"),
        basis: "live-cycle",
        overdue,
        missedLastRun: missed,
        runInProgress,
        runMs: 191_805_992,
        deployMs: 9_943_518,
      };
  const stages = [
    { id: "mr", label: "Bot merge request", state: "done", at: at("2026-12-09T08:12:00Z"), note: "code 3000 merged", link: mrUrl },
    { id: "checks", label: "Metadata checks", state: "done", at: at("2026-12-09T08:26:00Z"), note: "pipeline success", link: mrUrl },
    { id: "merged", label: "Merged", state: "done", at: mergedAt, note: null, link: mrUrl },
    { id: "build", label: "Build", state: "unknown", at: null, note: null, link: MONITOR },
    { id: "published", label: "Published", state: "active", at: null, note: "now 0.2.5, target 0.3.0", link: packageUrl },
  ];
  const state = {
    app: {
      packageId: "com.nooto.app", name: "Nooto", repoUrl: "https://github.com/nooto-app/nooto",
      metadataUrl: "https://gitlab.com/fdroid/fdroiddata/-/blob/master/metadata/com.nooto.app.yml", packageUrl,
    },
    target: {
      versionCode: 3000,
      versionName: "0.3.0",
      mrIid: 2150,
      mrUrl,
      state: "merged",
      newerOpen: noCycle ? null : { versionCode: 3001, mrIid: 2151, mrUrl: "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/2151" },
    },
    publish: { versionName: "0.2.5", versionCode: 2500, status: "older" },
    stages,
    cycle,
    eta,
    meta: { fetchedAt: now - 4 * 60_000 },
  };

  if (variant === "published") {
    state.publish = { versionName: "0.3.0", versionCode: 3000, status: "current" };
    state.stages = state.stages.map((s) => (s.id === "published" ? { ...s, state: "done", note: "0.3.0 is on F-Droid" } : s));
  }

  if (variant === "newer") {
    state.publish = { versionName: "0.3.1", versionCode: 3001, status: "newer" };
    state.stages = state.stages.map((s) => (s.id === "published" ? { ...s, state: "done", note: "published 0.3.1 is newer than target 0.3.0" } : s));
    state.eta = { expected: null, basis: "unknown", overdue: false, missedLastRun: false, runInProgress: false, runMs: null, deployMs: null };
  }

  if (variant === "mrfail") {
    state.target = { ...state.target, state: "pending" };
    state.stages = state.stages.map((s) =>
      ["mr", "checks", "merged"].includes(s.id)
        ? { ...s, state: "unknown", at: null, note: "could not load merge requests" }
        : s);
    state.eta = { expected: null, basis: "unknown", overdue: false, missedLastRun: false, runInProgress: false, runMs: null, deployMs: null };
  }

  return state;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const query = input.value.trim();
  if (!query) {
    input.focus();
    return;
  }
  if (isMock) runMock(params.get("mock"));
  else lookup(query);
});

footerMeta.textContent = "";

if (isMock) {
  devBar();
  runMock(params.get("mock"));
} else {
  restore();
}
