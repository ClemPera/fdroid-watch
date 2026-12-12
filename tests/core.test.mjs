import { test } from "node:test";
import assert from "node:assert/strict";

import * as core from "../public/core.js";

const { compareVersion, deriveState, normalizeVersion, parseMrTitle } = core;

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-12-11T00:00:00Z");

const BUILD_START = Date.parse("2026-12-07T21:46:35Z");
const BUILD_END = Date.parse("2026-12-10T03:03:20.992Z");
const DEPLOY_START = Date.parse("2026-12-10T18:12:04Z");
const DEPLOY_END = Date.parse("2026-12-10T20:57:47.518Z");
const STEP_START = Date.parse("2026-12-10T20:58:18Z");
const MERGED_AT = Date.parse("2026-12-10T06:43:17Z");
const RUN_MS = BUILD_END - BUILD_START;
const DEPLOY_MS = DEPLOY_END - DEPLOY_START;

const METADATA = `AutoName: Nooto
CurrentVersion: 0.3.0
CurrentVersionCode: 3000
UpdateCheckMode: Tags ^client-v[0-9.]+$
Repo: https://github.com/ClemPera/Nooto
`;

const OLDER_METADATA = METADATA.replace("CurrentVersion: 0.3.0", "CurrentVersion: 0.2.5").replace(
  "CurrentVersionCode: 3000",
  "CurrentVersionCode: 2005",
);

const BARE_METADATA = METADATA.replace(/^CurrentVersion:.*\n/m, "").replace(/^CurrentVersionCode:.*\n/m, "");

const SUCCESS_PIPELINE = {
  61566: [{ status: "success", updated_at: "2026-12-10T06:56:00Z" }],
};

function iso(ms) {
  return new Date(ms).toISOString();
}

function botMr(overrides = {}) {
  return {
    iid: 61566,
    title: "bot: Update Nooto to 3000",
    state: "merged",
    created_at: "2026-12-10T05:14:46Z",
    merged_at: iso(MERGED_AT),
    labels: ["fdroid-bot"],
    web_url: "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/61566",
    description: "Closes ~com.nooto.app",
    ...overrides,
  };
}

function botMrFor(code, overrides = {}) {
  const iid = overrides.iid ?? code;
  return botMr({
    iid,
    title: `bot: Update Nooto to ${code}`,
    web_url: `https://gitlab.com/fdroid/fdroiddata/-/merge_requests/${iid}`,
    ...overrides,
  });
}

function cycle(overrides = {}) {
  return {
    step: "build",
    stepStart: STEP_START,
    stepEnd: null,
    lastDeployStart: DEPLOY_START,
    lastDeploy: DEPLOY_END,
    buildWindow: { start: BUILD_START, end: BUILD_END },
    live: true,
    error: null,
    ...overrides,
  };
}

function state(overrides = {}) {
  return deriveState({
    packageId: "com.nooto.app",
    metadataYaml: METADATA,
    mrs: [botMr()],
    pipelinesByIid: SUCCESS_PIPELINE,
    packageApi: { versionName: "0.2.5", versionCode: 2005 },
    cycle: cycle(),
    now: NOW,
    ...overrides,
  });
}

function stage(s, id) {
  return s.stages.find((item) => item.id === id);
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function svgResponse(value) {
  return new Response(`<svg xmlns="http://www.w3.org/2000/svg"><title>v: ${value}</title></svg>`);
}

const originalFetches = new WeakMap();

function stubFetch(t, handler) {
  if (!originalFetches.has(t)) {
    originalFetches.set(t, globalThis.fetch);
    t.after(() => {
      globalThis.fetch = originalFetches.get(t);
    });
  }
  const calls = [];
  globalThis.fetch = (url, init) => {
    calls.push({ url: String(url), init });
    return handler(String(url), init);
  };
  return calls;
}

let importCount = 0;
function freshCore() {
  importCount += 1;
  return import(`../public/core.js?case=${importCount}`);
}

function stubApp(t, packageId, options = {}) {
  const {
    meta = METADATA,
    metadataStatus = 200,
    metadataError = false,
    mrs = [],
    mrsStatus = 200,
    mrsError = false,
    pipeline = null,
    pipelineError = false,
    packageApiValues = {},
    packageApiStatus = 200,
    packageApiError = false,
    cycleValues = {},
    cycleError = false,
  } = options;

  return stubFetch(t, (url) => {
    const decoded = decodeURIComponent(url);
    if (url.includes(`metadata%2F${packageId}.yml`)) {
      if (metadataError) throw new Error("network down");
      if (metadataStatus !== 200) return new Response("metadata error", { status: metadataStatus });
      return new Response(meta);
    }
    if (url.includes(`source_branch=${packageId}`)) {
      if (mrsError) throw new Error("network down");
      return jsonResponse(mrs, mrsStatus);
    }
    if (url.includes("/pipelines")) {
      if (pipelineError) throw new Error("network down");
      return jsonResponse(pipeline ?? []);
    }
    if (decoded.includes(`api/v1/packages/${packageId}`)) {
      if (packageApiError) throw new Error("network down");
      if (packageApiStatus === 404) return svgResponse("resource not found");
      if (packageApiStatus !== 200) return new Response("package api error", { status: packageApiStatus });
      const query = decoded.match(/[?&]query=([^&]+)/)?.[1] ?? "";
      let value = packageApiValues[query];
      if (Array.isArray(value)) value = value.length > 1 ? value.shift() : value[0];
      if (value == null) value = "no result";
      if (value instanceof Response) return value;
      return svgResponse(String(value));
    }
    if (decoded.includes("img.shields.io/badge/dynamic/json")) {
      if (cycleError) throw new Error("network down");
      const file = decoded.match(/status\/(running|deploy|build)\.json/)?.[1];
      const query = decoded.match(/[?&]query=([^&]+)/)?.[1] ?? "";
      let value = cycleValues[`${file}:${query}`];
      if (Array.isArray(value)) value = value.length > 1 ? value.shift() : value[0];
      if (value == null) value = "no result";
      if (value instanceof Response) return value;
      return svgResponse(String(value));
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

const LIVE_CYCLE = {
  "running:$.subcommand": "build",
  "running:$.startTimestamp": String(STEP_START),
  "running:$.endTimestamp": "no result",
  "deploy:$.startTimestamp": String(DEPLOY_START),
  "deploy:$.endTimestamp": String(DEPLOY_END),
  "build:$.startTimestamp": String(BUILD_START),
  "build:$.endTimestamp": String(BUILD_END),
};

const LIVE_PACKAGE_API = {
  "$.packages[0].versionName": "0.2.5",
  "$.suggestedVersionCode": "2005",
};

function cycleCalls(calls, file, query) {
  return calls.filter((call) => {
    const decoded = decodeURIComponent(call.url);
    return decoded.includes(`/repo/status/${file}.json`) && decoded.includes(`query=${query}`);
  });
}

function packageApiCalls(calls, packageId, query) {
  return calls.filter((call) => {
    const decoded = decodeURIComponent(call.url);
    return decoded.includes(`api/v1/packages/${packageId}`) && decoded.includes(`query=${query}`);
  });
}

test("exports exactly the contract surface", () => {
  assert.deepEqual(Object.keys(core).sort(), [
    "compareVersion",
    "deriveState",
    "loadApp",
    "normalizeVersion",
    "parseMrTitle",
    "resolveApp",
  ]);
});

test("normalizeVersion strips whitespace and a leading v", () => {
  assert.equal(normalizeVersion("v0.3.0"), "0.3.0");
  assert.equal(normalizeVersion("  0.3.0 "), "0.3.0");
  assert.equal(normalizeVersion("V1.2.3"), "1.2.3");
  assert.equal(normalizeVersion(null), "");
  assert.equal(normalizeVersion(undefined), "");
});

test("compareVersion compares numeric tuples and prereleases", () => {
  assert.equal(compareVersion("0.3", "0.3.0"), 0);
  assert.equal(compareVersion("1.10.0", "1.9.0"), 1);
  assert.equal(compareVersion("1.9.0", "1.10.0"), -1);
  assert.equal(compareVersion("v2.0", "2.0.1"), -1);
  assert.equal(compareVersion("v0.3.0", "0.3.0"), 0);
  assert.equal(compareVersion("1.0.0-rc1", "1.0.0"), -1);
  assert.equal(compareVersion("1.0.0", "1.0.0-rc1"), 1);
  assert.equal(compareVersion("1.0.0-rc1", "1.0.0-rc2"), -1);
  assert.equal(compareVersion("1.0.0-beta", "1.0.0-alpha"), 1);
});

test("compareVersion returns null when either side is not a version", () => {
  assert.equal(compareVersion("foo", "bar"), null);
  assert.equal(compareVersion("foo", "foo"), null);
  assert.equal(compareVersion("nightly", "0.3.0"), null);
  assert.equal(compareVersion("0.3.0", ""), null);
});

test("parseMrTitle reads bot update titles", () => {
  assert.deepEqual(parseMrTitle("bot: Update Nooto to 3000"), { appName: "Nooto", versionCode: 3000 });
  assert.deepEqual(parseMrTitle("bot: Update com.nooto.app to 12"), {
    appName: "com.nooto.app",
    versionCode: 12,
  });
  assert.deepEqual(parseMrTitle("BOT: Update Nooto to 7"), { appName: "Nooto", versionCode: 7 });
  assert.equal(parseMrTitle("Add com.nooto.app (Nooto)"), null);
  assert.equal(parseMrTitle("bot: Update Nooto to later"), null);
  assert.equal(parseMrTitle(""), null);
});

test("deriveState returns the frozen shape and app links", () => {
  const s = state();
  assert.deepEqual(Object.keys(s).sort(), ["app", "cycle", "eta", "meta", "publish", "stages", "target"]);
  assert.deepEqual(Object.keys(s.target).sort(), [
    "mrIid",
    "mrUrl",
    "newerOpen",
    "state",
    "versionCode",
    "versionName",
  ]);
  assert.deepEqual(Object.keys(s.publish).sort(), ["status", "versionCode", "versionName"]);
  assert.deepEqual(Object.keys(s.eta).sort(), [
    "basis",
    "deployMs",
    "expected",
    "missedLastRun",
    "overdue",
    "runInProgress",
    "runMs",
  ]);
  assert.deepEqual(s.meta, { fetchedAt: NOW });
  assert.equal(s.app.packageId, "com.nooto.app");
  assert.equal(s.app.name, "Nooto");
  assert.equal(s.app.metadataUrl, "https://gitlab.com/fdroid/fdroiddata/-/blob/master/metadata/com.nooto.app.yml");
  assert.equal(s.app.packageUrl, "https://f-droid.org/packages/com.nooto.app/");
  assert.equal(s.app.repoUrl, "https://github.com/ClemPera/Nooto");
  assert.equal(s.target.versionCode, 3000);
  assert.equal(s.target.versionName, "0.3.0");
  assert.equal(s.target.mrIid, 61566);
  assert.equal(s.target.state, "merged");
  assert.equal(s.target.newerOpen, null);
  assert.deepEqual(s.publish, { versionName: "0.2.5", versionCode: 2005, status: "older" });
});

test("target selection uses the current code match, then the highest code", () => {
  const exact = state({
    mrs: [botMrFor(3000), botMrFor(4000, { state: "opened", merged_at: null })],
  });
  assert.equal(exact.target.versionCode, 3000);
  assert.equal(exact.target.versionName, "0.3.0");
  assert.equal(exact.target.state, "merged");
  assert.deepEqual(exact.target.newerOpen, {
    versionCode: 4000,
    mrIid: 4000,
    mrUrl: "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/4000",
  });

  const highest = state({
    metadataYaml: OLDER_METADATA,
    mrs: [botMrFor(3000), botMrFor(3100)],
  });
  assert.equal(highest.target.versionCode, 3100);
  assert.equal(highest.target.versionName, null);
  assert.equal(highest.target.state, "merged");
});

test("target falls back to the metadata code when no bot MR exists", () => {
  const s = state({ mrs: [] });
  assert.equal(s.target.versionCode, 3000);
  assert.equal(s.target.versionName, "0.3.0");
  assert.equal(s.target.mrIid, null);
  assert.equal(s.target.mrUrl, null);
  assert.equal(s.target.state, "pending");
  assert.equal(s.target.newerOpen, null);
});

test("newerOpen picks the highest open bot MR above the target code", () => {
  const s = state({
    mrs: [
      botMrFor(3000),
      botMrFor(4000, { state: "opened", merged_at: null }),
      botMrFor(5000, { state: "closed", merged_at: null }),
      botMrFor(6000, { state: "opened", merged_at: null }),
      botMr({
        iid: 7000,
        title: "Add another app",
        state: "opened",
        merged_at: null,
        labels: [],
      }),
    ],
  });
  assert.equal(s.target.versionCode, 3000);
  assert.deepEqual(s.target.newerOpen, {
    versionCode: 6000,
    mrIid: 6000,
    mrUrl: "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/6000",
  });
});

test("newerOpen is null when nothing open is newer", () => {
  const s = state({
    mrs: [botMrFor(3000), botMrFor(2500, { state: "opened", merged_at: null })],
  });
  assert.equal(s.target.newerOpen, null);
});

test("stages have the fixed order and live notes", () => {
  const s = state();
  assert.deepEqual(
    s.stages.map((item) => item.id),
    ["mr", "checks", "merged", "build", "published"],
  );
  assert.deepEqual(
    s.stages.map((item) => item.label),
    ["Bot merge request", "Metadata checks", "Merged", "Build", "Published"],
  );

  const mr = stage(s, "mr");
  assert.equal(mr.state, "done");
  assert.equal(mr.at, Date.parse("2026-12-10T05:14:46Z"));
  assert.equal(mr.note, "code 3000 merged");
  assert.equal(mr.link, "https://gitlab.com/fdroid/fdroiddata/-/merge_requests/61566");

  const checks = stage(s, "checks");
  assert.equal(checks.state, "done");
  assert.equal(checks.at, Date.parse("2026-12-10T06:56:00Z"));
  assert.equal(checks.note, "pipeline success");

  const merged = stage(s, "merged");
  assert.equal(merged.state, "done");
  assert.equal(merged.at, MERGED_AT);
  assert.equal(merged.note, null);

  const build = stage(s, "build");
  assert.equal(build.state, "unknown");
  assert.equal(build.at, null);
  assert.equal(
    build.note,
    "build run in progress since 2026-12-10 (UTC); the build server does not list which apps a run included.",
  );
  assert.equal(build.link, "https://monitor.f-droid.org/builds/running");

  const published = stage(s, "published");
  assert.equal(published.state, "active");
  assert.equal(published.at, null);
  assert.equal(published.note, "now 0.2.5, target 0.3.0");
  assert.equal(published.link, "https://f-droid.org/packages/com.nooto.app/");
});

test("mrs failure degrades the MR-linked stages to unknown", () => {
  const s = state({ mrsFailed: true });
  assert.equal(s.target.state, "unknown");
  for (const id of ["mr", "checks", "merged"]) {
    assert.equal(stage(s, id).state, "unknown");
    assert.equal(stage(s, id).at, null);
    assert.equal(stage(s, id).note, "could not load merge requests");
  }
  assert.equal(stage(s, "build").state, "unknown");
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
});

test("mr stage is pending with a note that follows UpdateCheckMode", () => {
  const tags = state({ mrs: [] });
  assert.equal(stage(tags, "mr").state, "pending");
  assert.equal(stage(tags, "mr").note, "bot has not opened one");

  const repoManifest = state({
    metadataYaml: METADATA.replace(/^UpdateCheckMode:.*$/m, "UpdateCheckMode: RepoManifest"),
    mrs: [],
  });
  assert.equal(stage(repoManifest, "mr").note, "bot has not opened one");

  const noMode = state({ metadataYaml: METADATA.replace(/^UpdateCheckMode:.*\n/m, ""), mrs: [] });
  assert.equal(stage(noMode, "mr").note, "bot has not opened one");

  const none = state({
    metadataYaml: METADATA.replace(/^UpdateCheckMode:.*$/m, "UpdateCheckMode: None"),
    mrs: [],
  });
  assert.equal(stage(none, "mr").note, "updates are not detected from tags");

  const staticMode = state({
    metadataYaml: METADATA.replace(/^UpdateCheckMode:.*$/m, "UpdateCheckMode: Static"),
    mrs: [],
  });
  assert.equal(stage(staticMode, "mr").note, "updates are not detected from tags");
});

test("checks stage follows the latest pipeline status", () => {
  const cases = [
    ["success", "done"],
    ["failed", "failed"],
    ["canceled", "failed"],
    ["running", "active"],
    ["pending", "active"],
    ["created", "active"],
  ];
  for (const [pipelineStatus, expected] of cases) {
    const s = state({
      pipelinesByIid: { 61566: [{ status: pipelineStatus, updated_at: "2026-12-10T06:56:00Z" }] },
    });
    assert.equal(stage(s, "checks").state, expected, pipelineStatus);
    assert.equal(stage(s, "checks").note, `pipeline ${pipelineStatus}`);
  }

  const missing = state({ pipelinesByIid: {} });
  assert.equal(stage(missing, "checks").state, "unknown");
  assert.equal(stage(missing, "checks").at, null);
  assert.equal(stage(missing, "checks").note, "pipeline unavailable");

  const noMr = state({ mrs: [], pipelinesByIid: {} });
  assert.equal(stage(noMr, "checks").state, "pending");
  assert.equal(stage(noMr, "checks").note, null);
});

test("merged stage is done, failed, or active for merged, closed, or opened", () => {
  const merged = stage(state(), "merged");
  assert.equal(merged.state, "done");
  assert.equal(merged.at, MERGED_AT);
  assert.equal(merged.note, null);

  const closed = stage(
    state({ mrs: [botMr({ state: "closed", merged_at: null })], pipelinesByIid: {} }),
    "merged",
  );
  assert.equal(closed.state, "failed");
  assert.equal(closed.at, null);
  assert.equal(closed.note, "MR closed without merge");

  const opened = stage(
    state({ mrs: [botMr({ state: "opened", merged_at: null })], pipelinesByIid: {} }),
    "merged",
  );
  assert.equal(opened.state, "active");
  assert.equal(opened.at, null);
  assert.equal(opened.note, "open, waiting for merge");
});

test("build stage is always unknown and its note comes from cycle availability", () => {
  const idle = state({ cycle: cycle({ step: null, stepStart: null, stepEnd: null }) });
  assert.equal(stage(idle, "build").state, "unknown");
  assert.equal(stage(idle, "build").at, null);
  assert.equal(
    stage(idle, "build").note,
    "last build run ended 2026-12-10 (UTC); the build server does not list which apps a run included.",
  );

  const offline = state({
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      lastDeployStart: null,
      lastDeploy: null,
      buildWindow: null,
      live: false,
    }),
  });
  assert.equal(stage(offline, "build").state, "unknown");
  assert.equal(stage(offline, "build").at, null);
  assert.equal(stage(offline, "build").note, "no live data, open the build monitor");
});

test("published stage covers current, older, unknown, missing, and not merged", () => {
  const current = state({
    packageApi: { versionName: "0.3.0", versionCode: 3000 },
  });
  assert.equal(current.publish.status, "current");
  assert.equal(stage(current, "published").state, "done");
  assert.equal(stage(current, "published").note, "0.3.0 is on F-Droid");

  const older = state();
  assert.equal(older.publish.status, "older");
  assert.equal(stage(older, "published").state, "active");
  assert.equal(stage(older, "published").note, "now 0.2.5, target 0.3.0");

  const unknown = state({
    metadataYaml: BARE_METADATA,
    packageApi: { versionName: "1.0.0", versionCode: null },
  });
  assert.equal(unknown.publish.status, "unknown");
  assert.equal(stage(unknown, "published").state, "active");
  assert.equal(stage(unknown, "published").note, "published version could not be compared");

  const missing = state({ packageApi: { versionName: null, versionCode: null } });
  assert.equal(missing.publish.status, "missing");
  assert.equal(stage(missing, "published").state, "pending");
  assert.equal(stage(missing, "published").note, "target 0.3.0 is not published yet");

  const packageDown = state({ packageApi: null, packageApiFailed: true });
  assert.equal(packageDown.publish.status, "unknown");
  assert.equal(stage(packageDown, "published").state, "active");
  assert.equal(stage(packageDown, "published").note, "could not load the published version");

  const notMerged = state({
    mrs: [botMr({ state: "opened", merged_at: null })],
    pipelinesByIid: {},
  });
  assert.equal(stage(notMerged, "published").state, "pending");
  assert.equal(stage(notMerged, "published").note, "not merged yet");
});

test("published stage at is always null", () => {
  const cases = [
    state(),
    state({ packageApi: { versionName: "0.3.0", versionCode: 3000 } }),
    state({ mrs: [botMr({ state: "opened", merged_at: null })], pipelinesByIid: {} }),
    state({ packageApi: { versionName: null, versionCode: null } }),
    state({ metadataYaml: BARE_METADATA, packageApi: { versionName: "1.0.0", versionCode: null } }),
  ];
  for (const s of cases) {
    assert.equal(stage(s, "published").at, null);
  }
});

test("publish status compares codes first and names as a fallback", () => {
  const byCode = state({
    packageApi: { versionName: "0.2.5", versionCode: 3000 },
  });
  assert.equal(byCode.publish.status, "current");

  const byNameCurrent = state({ packageApi: { versionName: "0.3.0", versionCode: null } });
  assert.equal(byNameCurrent.publish.status, "current");

  const byNameOlder = state({ packageApi: { versionName: "0.2.5", versionCode: null } });
  assert.equal(byNameOlder.publish.status, "older");

  const noPublished = state({ packageApi: { versionName: null, versionCode: null } });
  assert.equal(noPublished.publish.status, "missing");
  assert.equal(noPublished.publish.versionName, null);
  assert.equal(noPublished.publish.versionCode, null);
});

test("publish status marks a present-but-unusable published name as unknown", () => {
  const s = state({ packageApi: { versionName: "nightly", versionCode: null } });
  assert.equal(s.publish.versionName, null);
  assert.equal(s.publish.status, "unknown");
  assert.equal(stage(s, "published").note, "published version could not be compared");
});

test("publish status compares the published code against the target, not the current code", () => {
  const s = state({
    metadataYaml: OLDER_METADATA,
    mrs: [botMrFor(3000)],
    packageApi: { versionName: "0.2.5", versionCode: 2005 },
  });
  assert.equal(s.target.versionCode, 3000);
  assert.equal(s.publish.status, "older");
});

test("current publish note names the target version even when the codes disagree", () => {
  const s = state({ packageApi: { versionName: "0.2.5", versionCode: 3000 } });
  assert.equal(s.publish.status, "current");
  assert.equal(stage(s, "published").note, "0.3.0 is on F-Droid");
});

test("publish status is newer when the published code is above the target", () => {
  const s = state({
    metadataYaml: METADATA.replace("CurrentVersion: 0.3.0", "CurrentVersion: 0.3.1").replace(
      "CurrentVersionCode: 3000",
      "CurrentVersionCode: 3001",
    ),
    mrs: [botMrFor(3000)],
    packageApi: { versionName: "0.3.1", versionCode: 3001 },
  });
  assert.equal(s.target.versionCode, 3000);
  assert.equal(s.publish.status, "newer");
  assert.equal(stage(s, "published").state, "done");
  assert.equal(stage(s, "published").at, null);
  assert.equal(stage(s, "published").note, "published 0.3.1 is newer than target 3000");
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
  assert.equal(s.eta.overdue, false);
});

test("publish status is newer by name when no target code exists", () => {
  const s = state({
    metadataYaml: METADATA.replace(/^CurrentVersionCode:.*\n/m, ""),
    packageApi: { versionName: "9.9.9", versionCode: null },
  });
  assert.equal(s.publish.status, "newer");
});

test("ETA counts the live in-progress run and deploy", () => {
  const s = state();
  assert.equal(s.eta.runInProgress, true);
  assert.equal(s.eta.runMs, RUN_MS);
  assert.equal(s.eta.deployMs, DEPLOY_MS);
  assert.equal(s.eta.basis, "live-cycle");
  assert.equal(s.eta.expected, Math.max(STEP_START + RUN_MS + DEPLOY_MS, MERGED_AT + 12 * HOUR, NOW + HOUR));
  assert.equal(s.eta.missedLastRun, false);
  assert.equal(s.eta.overdue, false);
});

test("runInProgress is false for a stale or future step start", () => {
  const stale = state({ cycle: cycle({ step: "build", stepStart: NOW - 8 * DAY, stepEnd: null }) });
  assert.equal(stale.eta.runInProgress, false);

  const future = state({ cycle: cycle({ step: "build", stepStart: NOW + HOUR, stepEnd: null }) });
  assert.equal(future.eta.runInProgress, false);
});

test("ETA adds one cycle when the merge landed after the run started", () => {
  const mergedAt = STEP_START + HOUR;
  const s = state({ mrs: [botMr({ merged_at: iso(mergedAt) })] });
  assert.equal(s.eta.runInProgress, true);
  assert.equal(s.eta.expected, STEP_START + 2 * (RUN_MS + DEPLOY_MS));
  assert.equal(s.eta.missedLastRun, true);
});

test("ETA idle branch uses now plus run and deploy", () => {
  const s = state({ cycle: cycle({ step: null, stepStart: null, stepEnd: null }) });
  assert.equal(s.eta.runInProgress, false);
  assert.equal(s.eta.expected, NOW + RUN_MS + DEPLOY_MS);
  assert.equal(s.eta.basis, "live-cycle");
  assert.equal(s.eta.missedLastRun, true);
});

test("ETA deploy-pending branch anchors on the finished build", () => {
  const lastDeploy = BUILD_END - HOUR;
  const s = state({
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      lastDeployStart: lastDeploy - DEPLOY_MS,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.expected, BUILD_END + DEPLOY_MS + RUN_MS + DEPLOY_MS);
  assert.equal(s.eta.missedLastRun, true);
});

test("ETA is unknown when the deploy fields are missing", () => {
  const s = state({
    mrs: [botMr({ merged_at: iso(NOW - 3 * DAY) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: { start: NOW - 10 * HOUR, end: NOW - HOUR },
      lastDeployStart: null,
      lastDeploy: null,
    }),
  });
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
  assert.equal(s.eta.overdue, false);
  assert.equal(s.eta.deployMs, null);
});

test("ETA deploy-pending branch with an early merge uses the direct deploy", () => {
  const start = NOW - 2 * DAY;
  const end = NOW;
  const lastDeployStart = NOW - 30 * HOUR;
  const lastDeploy = lastDeployStart + DEPLOY_MS;
  const s = state({
    mrs: [botMr({ merged_at: iso(NOW - 3 * DAY) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: { start, end },
      lastDeployStart,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.expected, end + DEPLOY_MS);
  assert.equal(s.eta.missedLastRun, false);
});

test("ETA clamps a past estimate to now plus one hour", () => {
  const lastDeploy = BUILD_END - HOUR;
  const s = state({
    mrs: [botMr({ merged_at: iso(BUILD_START - DAY) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      lastDeployStart: lastDeploy - DEPLOY_MS,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.expected, NOW + HOUR);
  assert.equal(s.eta.overdue, false);
});

test("ETA clamps to twelve hours after the merge", () => {
  const mergedAt = NOW - HOUR;
  const lastDeploy = NOW - 10 * HOUR;
  const s = state({
    mrs: [botMr({ merged_at: iso(mergedAt) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: { start: NOW - 10 * HOUR, end: NOW - 9 * HOUR },
      lastDeployStart: lastDeploy - DEPLOY_MS,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.runMs, HOUR);
  assert.equal(s.eta.deployMs, DEPLOY_MS);
  assert.equal(s.eta.expected, mergedAt + 12 * HOUR);
  assert.equal(s.eta.overdue, false);
});

test("ETA is overdue when the raw estimate is more than a day past", () => {
  const lastDeployStart = NOW - 4 * DAY;
  const lastDeploy = lastDeployStart + DEPLOY_MS;
  const end = NOW - 3 * DAY;
  const s = state({
    mrs: [botMr({ merged_at: iso(NOW - 6 * DAY) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: { start: NOW - 5 * DAY, end },
      lastDeployStart,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.overdue, true);
  assert.equal(s.eta.expected, end + DEPLOY_MS);
  assert.ok(s.eta.expected < NOW);
  assert.ok(s.eta.expected + DAY < NOW);
  assert.equal(s.eta.missedLastRun, false);
});

test("ETA is not overdue at twenty-three hours past and clamps forward", () => {
  const rawExpected = NOW - 23 * HOUR;
  const lastDeployStart = NOW - 4 * DAY;
  const lastDeploy = lastDeployStart + DEPLOY_MS;
  const s = state({
    mrs: [botMr({ merged_at: iso(NOW - 6 * DAY) })],
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: { start: NOW - 5 * DAY, end: rawExpected - DEPLOY_MS },
      lastDeployStart,
      lastDeploy,
    }),
  });
  assert.equal(s.eta.overdue, false);
  assert.equal(s.eta.expected, NOW + HOUR);
  assert.ok(s.eta.expected > NOW);
});

test("ETA is unknown when the target is not merged", () => {
  const s = state({ mrs: [botMr({ state: "opened", merged_at: null })] });
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
  assert.equal(s.eta.missedLastRun, false);
});

test("ETA is unknown when the cycle has no run duration", () => {
  const s = state({
    cycle: cycle({
      step: null,
      stepStart: null,
      stepEnd: null,
      buildWindow: null,
      lastDeployStart: null,
      lastDeploy: null,
    }),
  });
  assert.equal(s.eta.runMs, null);
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
});

test("ETA is unknown when the version is already published", () => {
  const s = state({
    packageApi: { versionName: "0.3.0", versionCode: 3000 },
  });
  assert.equal(s.publish.status, "current");
  assert.equal(s.eta.expected, null);
  assert.equal(s.eta.basis, "unknown");
});

test("ETA never uses a deploy step duration as the build duration", () => {
  const s = state({
    cycle: cycle({
      step: "deploy",
      stepStart: NOW - 5 * HOUR,
      stepEnd: NOW - HOUR,
      buildWindow: null,
    }),
  });
  assert.equal(s.eta.runInProgress, false);
  assert.equal(s.eta.runMs, null);
  assert.equal(s.eta.deployMs, DEPLOY_MS);
});

test("ETA uses a build step duration when the build window is incomplete", () => {
  const s = state({
    cycle: cycle({
      step: "build",
      stepStart: NOW - 5 * HOUR,
      stepEnd: NOW - HOUR,
      buildWindow: null,
    }),
  });
  assert.equal(s.eta.runMs, 4 * HOUR);
});

test("ETA prefers the build window over the step duration", () => {
  const s = state({
    cycle: cycle({ step: "deploy", stepStart: NOW - 5 * HOUR, stepEnd: NOW - HOUR }),
  });
  assert.equal(s.eta.runMs, RUN_MS);
});

test("ETA clamps negative cycle durations to zero", () => {
  const s = state({
    cycle: cycle({
      step: "build",
      stepStart: NOW - HOUR,
      stepEnd: NOW - 5 * HOUR,
      buildWindow: { start: NOW, end: NOW - DAY },
      lastDeployStart: NOW,
      lastDeploy: NOW - HOUR,
    }),
  });
  assert.equal(s.eta.runMs, 0);
  assert.equal(s.eta.deployMs, 0);
});

test("ETA deploy duration is null when deploy timestamps are missing", () => {
  const s = state({ cycle: cycle({ lastDeployStart: null, lastDeploy: null }) });
  assert.equal(s.eta.deployMs, null);
});

test("cycle output is all null without a feed", () => {
  const s = state({ cycle: null });
  assert.deepEqual(s.cycle, {
    step: null,
    stepStart: null,
    stepEnd: null,
    lastDeployStart: null,
    lastDeploy: null,
    buildWindow: null,
    live: false,
    error: null,
  });
  assert.equal(s.eta.basis, "unknown");
});

test("loadApp maps the live cycle, stages, and ETA", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.nooto.app", {
    meta: METADATA,
    mrs: [botMr()],
    pipeline: SUCCESS_PIPELINE[61566],
    packageApiValues: LIVE_PACKAGE_API,
    cycleValues: LIVE_CYCLE,
  });

  const s = await loadApp("com.nooto.app");
  assert.equal(s.app.name, "Nooto");
  assert.equal(s.target.versionCode, 3000);
  assert.equal(s.target.versionName, "0.3.0");
  assert.equal(s.target.state, "merged");
  assert.deepEqual(s.publish, { versionName: "0.2.5", versionCode: 2005, status: "older" });
  assert.equal(s.cycle.live, true);
  assert.equal(s.cycle.step, "build");
  assert.equal(s.cycle.stepStart, STEP_START);
  assert.equal(s.cycle.stepEnd, null);
  assert.equal(s.cycle.lastDeployStart, DEPLOY_START);
  assert.equal(s.cycle.lastDeploy, DEPLOY_END);
  assert.deepEqual(s.cycle.buildWindow, { start: BUILD_START, end: BUILD_END });
  assert.equal(s.cycle.error, null);
  assert.equal(s.eta.runInProgress, true);
  assert.equal(s.eta.expected, Math.max(STEP_START + RUN_MS + DEPLOY_MS, MERGED_AT + 12 * HOUR, NOW + HOUR));
  assert.equal(s.eta.basis, "live-cycle");
  assert.equal(s.eta.missedLastRun, false);
  assert.equal(s.eta.overdue, false);
  assert.equal(
    stage(s, "build").note,
    "build run in progress since 2026-12-10 (UTC); the build server does not list which apps a run included.",
  );
});

test("loadApp keeps live when only one cycle field parses", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.onecycle", {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: { "build:$.endTimestamp": String(BUILD_END) },
  });
  const s = await loadApp("com.example.onecycle");
  assert.equal(s.cycle.live, true);
  assert.equal(s.cycle.step, null);
  assert.deepEqual(s.cycle.buildWindow, { start: null, end: BUILD_END });
  assert.equal(s.cycle.error, null);
});

test("loadApp maps no result fields to null and stays not live without a value", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.nocycle", { meta: METADATA, mrs: [botMr()] });
  const s = await loadApp("com.example.nocycle");
  assert.equal(s.cycle.live, false);
  assert.equal(s.cycle.step, null);
  assert.equal(s.cycle.buildWindow, null);
  assert.equal(s.cycle.error, null);
  assert.equal(s.eta.basis, "unknown");
  assert.equal(stage(s, "build").note, "no live data, open the build monitor");
});

test("loadApp counts a failed cycle query and keeps the other fields", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.partialcycle", {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: {
      ...LIVE_CYCLE,
      "running:$.subcommand": new Response("boom", { status: 500 }),
    },
  });
  const s = await loadApp("com.example.partialcycle");
  assert.equal(s.cycle.live, true);
  assert.equal(s.cycle.step, null);
  assert.equal(s.cycle.stepStart, STEP_START);
  assert.equal(s.cycle.buildWindow.start, BUILD_START);
  assert.equal(s.cycle.error, "1/7 cycle queries failed");
});

test("loadApp reports a fully failed cycle as not live", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.downcycle", {
    meta: METADATA,
    mrs: [botMr()],
    cycleError: true,
  });
  const s = await loadApp("com.example.downcycle");
  assert.equal(s.cycle.live, false);
  assert.equal(s.cycle.step, null);
  assert.equal(s.cycle.buildWindow, null);
  assert.equal(s.cycle.error, "7/7 cycle queries failed");
  assert.equal(s.eta.basis, "unknown");
});

test("cycle retries an inaccessible field once with a cache buster", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.retry";
  const calls = stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: { "build:$.startTimestamp": ["inaccessible", String(BUILD_START)] },
  });

  const s = await loadApp(id);
  assert.equal(s.cycle.buildWindow.start, BUILD_START);
  assert.equal(s.cycle.live, true);
  assert.equal(s.cycle.error, null);
  const fieldCalls = cycleCalls(calls, "build", "$.startTimestamp");
  assert.equal(fieldCalls.length, 2);
  assert.notEqual(fieldCalls[0].url, fieldCalls[1].url);
});

test("cycle does not retry no result or 404", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.absent";
  const calls = stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: {
      "build:$.startTimestamp": ["no result"],
      "build:$.endTimestamp": ["404"],
    },
  });

  const s = await loadApp(id);
  assert.equal(s.cycle.buildWindow, null);
  assert.equal(s.cycle.error, null);
  assert.equal(cycleCalls(calls, "build", "$.startTimestamp").length, 1);
  assert.equal(cycleCalls(calls, "build", "$.endTimestamp").length, 1);
});

test("cycle stays not live when every field is inaccessible after the retry", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.allinaccessible";
  const cycleValues = {};
  for (const key of Object.keys(LIVE_CYCLE)) cycleValues[key] = ["inaccessible"];
  stubApp(t, id, { meta: METADATA, mrs: [botMr()], cycleValues });

  const s = await loadApp(id);
  assert.equal(s.cycle.live, false);
  assert.equal(s.cycle.error, "7/7 cycle queries failed");
  assert.equal(s.eta.basis, "unknown");
});

test("cycle counts only fields that still fail after the retry", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.mixedretry";
  stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: { ...LIVE_CYCLE, "running:$.subcommand": ["inaccessible"] },
  });

  const s = await loadApp(id);
  assert.equal(s.cycle.live, true);
  assert.equal(s.cycle.step, null);
  assert.equal(s.cycle.error, "1/7 cycle queries failed");
});

test("cycle status requests go through the www f-droid host", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.wwwhost";
  const calls = stubApp(t, id, { meta: METADATA, mrs: [botMr()], cycleValues: LIVE_CYCLE });

  await loadApp(id);
  const statusCalls = calls.filter((call) => decodeURIComponent(call.url).includes("/repo/status/"));
  assert.equal(statusCalls.length, 7);
  for (const call of statusCalls) {
    assert.match(decodeURIComponent(call.url), /url=https:\/\/www\.f-droid\.org\/repo\/status\//);
  }
});

test("Shields parsing decodes HTML entities and requires the v prefix", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.entities", {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: {
      "running:$.subcommand": "build &amp; deploy&quot;x&#39;y",
    },
  });
  const s = await loadApp("com.example.entities");
  assert.equal(s.cycle.step, "build & deploy\"x'y");
  assert.equal(s.cycle.live, true);

  const { loadApp: secondLoadApp } = await freshCore();
  stubApp(t, "com.example.noprefix", {
    meta: METADATA,
    mrs: [botMr()],
    cycleValues: {
      "running:$.subcommand": new Response("<svg><title>build</title></svg>"),
    },
  });
  const second = await secondLoadApp("com.example.noprefix");
  assert.equal(second.cycle.step, null);
  assert.equal(second.cycle.live, false);
});

test("Shields error tokens map to null instead of a fake value", async (t) => {
  const tokens = ["no result", "query not supported", "invalid properties", "inaccessible", "404", ""];
  for (let i = 0; i < tokens.length; i++) {
    const { loadApp } = await freshCore();
    const id = `com.example.token${i}`;
    stubApp(t, id, {
      meta: METADATA,
      mrs: [botMr()],
      cycleValues: { "running:$.subcommand": tokens[i] },
    });
    const s = await loadApp(id);
    assert.equal(s.cycle.step, null, tokens[i]);
    assert.equal(s.cycle.live, false, tokens[i]);
  }
});

test("loadApp reads published name and code from the package API", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.nooto.app", {
    meta: METADATA,
    mrs: [botMr()],
    packageApiValues: LIVE_PACKAGE_API,
  });
  const s = await loadApp("com.nooto.app");
  assert.deepEqual(s.publish, { versionName: "0.2.5", versionCode: 2005, status: "older" });
});

test("package API retries an inaccessible code once with a cache buster", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.pkgretry";
  const calls = stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    packageApiValues: {
      "$.packages[0].versionName": "0.2.5",
      "$.suggestedVersionCode": ["inaccessible", "2005"],
    },
  });

  const s = await loadApp(id);
  assert.equal(s.publish.versionCode, 2005);
  assert.equal(s.publish.versionName, "0.2.5");
  assert.equal(s.publish.status, "older");
  const fieldCalls = packageApiCalls(calls, id, "$.suggestedVersionCode");
  assert.equal(fieldCalls.length, 2);
  assert.notEqual(fieldCalls[0].url, fieldCalls[1].url);
});

test("package API failing on both passes degrades to unknown", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.pkgdown";
  stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    packageApiStatus: 500,
  });

  const s = await loadApp(id);
  assert.equal(s.publish.status, "unknown");
  assert.equal(s.publish.versionName, null);
  assert.equal(s.publish.versionCode, null);
  assert.equal(stage(s, "published").note, "could not load the published version");
});

test("package API staying inaccessible after the retry degrades to unknown", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.pkgblocked";
  stubApp(t, id, {
    meta: METADATA,
    mrs: [botMr()],
    packageApiValues: {
      "$.packages[0].versionName": ["inaccessible"],
      "$.suggestedVersionCode": ["inaccessible"],
    },
  });

  const s = await loadApp(id);
  assert.equal(s.publish.status, "unknown");
  assert.equal(stage(s, "published").note, "could not load the published version");
});

test("loadApp leaves publish.versionName null when the name query has no result", async (t) => {
  const { loadApp } = await freshCore();
  stubApp(t, "com.example.noname", {
    meta: METADATA,
    mrs: [botMr()],
    packageApiValues: {
      "$.packages[0].versionName": "no result",
      "$.suggestedVersionCode": "2005",
    },
  });
  const s = await loadApp("com.example.noname");
  assert.equal(s.publish.versionName, null);
  assert.equal(s.publish.versionCode, 2005);
  assert.equal(s.publish.status, "older");
});

test("loadApp never requests the f-droid version badge", async (t) => {
  const { loadApp } = await freshCore();
  const calls = stubApp(t, "com.example.nobadge", {
    meta: METADATA,
    mrs: [botMr()],
    packageApiValues: LIVE_PACKAGE_API,
  });
  await loadApp("com.example.nobadge");
  assert.equal(calls.some((call) => call.url.includes("img.shields.io/f-droid/")), false);
});

test("loadApp requests every remote call with an abort signal and an 8 s timeout", async (t) => {
  const { loadApp } = await freshCore();
  const originalTimeout = AbortSignal.timeout;
  const delays = [];
  AbortSignal.timeout = (ms) => {
    delays.push(ms);
    return originalTimeout.call(AbortSignal, ms);
  };
  t.after(() => {
    AbortSignal.timeout = originalTimeout;
  });

  const calls = stubApp(t, "com.example.signals", {
    meta: METADATA,
    mrs: [botMr()],
    pipeline: SUCCESS_PIPELINE[61566],
    packageApiValues: LIVE_PACKAGE_API,
    cycleValues: LIVE_CYCLE,
  });
  await loadApp("com.example.signals");

  assert.ok(calls.length >= 7);
  assert.ok(calls.every((call) => call.init?.signal instanceof AbortSignal));
  assert.ok(delays.length >= 3);
  assert.ok(delays.every((ms) => ms === 8000));
});

test("resolveApp takes the app id path without searching merge requests", async (t) => {
  const { resolveApp } = await freshCore();
  const calls = stubFetch(t, (url) => {
    if (url.includes("metadata%2Fcom.example.id.yml")) return new Response("AutoName: Example\n");
    throw new Error(`unexpected fetch ${url}`);
  });

  const result = await resolveApp("com.example.id");
  assert.deepEqual(result, { packageId: "com.example.id", name: "Example" });
  assert.equal(calls.some((call) => call.url.includes("search=")), false);
});

test("resolveApp lists distinct candidates when a name is ambiguous", async (t) => {
  const { resolveApp } = await freshCore();
  stubFetch(t, (url) => {
    if (url.includes("search=nooto")) {
      return jsonResponse([
        { description: "Closes ~com.alpha.one" },
        { description: "Closes ~com.beta.two and ~com.alpha.one" },
      ]);
    }
    throw new Error(`unexpected fetch ${url}`);
  });

  await assert.rejects(
    () => resolveApp("nooto"),
    (err) =>
      err.message === 'Multiple apps match "nooto": com.alpha.one, com.beta.two. Enter the full app id.',
  );
});

test("resolveApp resolves a single token and de-duplicates it", async (t) => {
  const { resolveApp } = await freshCore();
  stubFetch(t, (url) => {
    if (url.includes("search=single")) {
      return jsonResponse([{ description: "~com.example.single" }, { description: "again ~com.example.single" }]);
    }
    if (url.includes("metadata%2Fcom.example.single.yml")) return new Response("AutoName: Single\n");
    throw new Error(`unexpected fetch ${url}`);
  });

  assert.deepEqual(await resolveApp("single"), { packageId: "com.example.single", name: "Single" });
});

test("resolveApp throws the hint when no token matches", async (t) => {
  const { resolveApp } = await freshCore();
  stubFetch(t, (url) => {
    if (url.includes("search=nothing")) return jsonResponse([{ description: "no package here" }]);
    throw new Error(`unexpected fetch ${url}`);
  });

  await assert.rejects(
    () => resolveApp("nothing"),
    (err) =>
      err.message ===
      'Could not resolve "nothing" to an F-Droid app id. Try the full id, for example com.example.app.',
  );
});

test("resolveApp rejects an empty query before fetching", async () => {
  await assert.rejects(() => core.resolveApp("   "), (err) => err.message === "Enter an app id or app name.");
});

test("loadApp throws not found only when every signal is absent", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.missing";
  stubApp(t, id, {
    metadataStatus: 404,
    mrs: [],
    packageApiStatus: 404,
  });
  await assert.rejects(
    () => loadApp(id),
    (err) => err.message === `App ${id} not found in fdroiddata.`,
  );
});

test("loadApp does not report not found when the package API transiently fails", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.pkgflaky";
  stubApp(t, id, {
    metadataStatus: 404,
    mrs: [],
    packageApiError: true,
  });
  const s = await loadApp(id);
  assert.equal(s.app.packageId, id);
  assert.equal(s.publish.status, "unknown");
});

test("package API retries a cached inaccessible down to a genuine not-found", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.cachednotfound";
  stubApp(t, id, {
    metadataStatus: 404,
    mrs: [],
    packageApiValues: {
      "$.packages[0].versionName": ["inaccessible", "resource not found"],
      "$.suggestedVersionCode": ["inaccessible", "resource not found"],
    },
  });
  await assert.rejects(
    () => loadApp(id),
    (err) => err.message === `App ${id} not found in fdroiddata.`,
  );
});

test("loadApp throws a transient metadata error instead of not found", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.flaky";
  stubApp(t, id, { metadataStatus: 500, mrs: [] });
  await assert.rejects(
    () => loadApp(id),
    (err) =>
      err.message === `Could not load metadata for ${id}.` && !/not found in fdroiddata/.test(err.message),
  );
});

test("loadApp throws the same transient error on a network failure", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.offline";
  stubApp(t, id, { metadataError: true, mrs: [] });
  await assert.rejects(
    () => loadApp(id),
    (err) => err.message === `Could not load metadata for ${id}.`,
  );
});

test("loadApp degrades when the package API fails instead of reporting not found", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.pkgfail";
  stubApp(t, id, {
    metadataStatus: 404,
    mrs: [],
    packageApiStatus: 500,
  });
  const s = await loadApp(id);
  assert.equal(s.app.packageId, id);
  assert.equal(s.publish.status, "unknown");
  assert.equal(s.target.state, "pending");
});

test("loadApp degrades when the MR fetch fails instead of reporting not found", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.mrfail";
  stubApp(t, id, {
    metadataStatus: 404,
    mrsError: true,
  });
  const s = await loadApp(id);
  assert.equal(s.app.packageId, id);
  assert.equal(s.target.state, "unknown");
});

test("loadApp keeps a real state when metadata exists but there are no MRs", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.only";
  stubApp(t, id, {
    meta: "AutoName: Only\nCurrentVersion: 1.2.3\nCurrentVersionCode: 123\n",
    mrs: [],
  });
  const s = await loadApp(id);
  assert.equal(s.app.name, "Only");
  assert.equal(s.target.state, "pending");
  assert.equal(s.publish.status, "missing");
});

test("loadApp keeps a real state when only the package API is available", async (t) => {
  const { loadApp } = await freshCore();
  const id = "com.example.packaged";
  stubApp(t, id, {
    metadataStatus: 404,
    mrs: [],
    packageApiValues: {
      "$.packages[0].versionName": "1.0.0",
      "$.suggestedVersionCode": "1000",
    },
  });
  const s = await loadApp(id);
  assert.equal(s.publish.versionName, "1.0.0");
  assert.equal(s.publish.versionCode, 1000);
  assert.equal(s.publish.status, "unknown");
});
