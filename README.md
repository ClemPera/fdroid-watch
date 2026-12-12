# fdroid-watch

[![tests](https://github.com/ClemPera/fdroid-watch/actions/workflows/tests.yml/badge.svg)](https://github.com/ClemPera/fdroid-watch/actions/workflows/tests.yml)

A static page that shows where a given F-Droid app release is in the publishing
pipeline, and when it will probably be published. Everything runs in the
browser: there is no server, no build step and no runtime dependencies.

Live at <https://fdroid-watch.nextmiracle.eu/>.

## How it works

The page asks for an F-Droid app id (or an app name). It fetches app metadata,
merge requests and pipelines from GitLab, the published version from Shields,
and the live f-droid.org build cycle through the Shields proxy. `public/core.js`
derives the pipeline state and an ETA.

### Where the data comes from

The browser may only call endpoints that send CORS headers, so it uses:

- `gitlab.com/api/v4/projects/fdroid%2Ffdroiddata/...` for app metadata. This is
  the GitLab API path, not the raw `/-/raw/` path, because only the API sends
  `Access-Control-Allow-Origin`.
- `gitlab.com/api/v4/projects/36528/merge_requests` for bot and inclusion merge
  requests, plus each MR's pipeline status.
- `img.shields.io/badge/dynamic/json` as a CORS proxy for `f-droid.org`: the
  package API (`suggestedVersionCode` and `packages[0].versionName` for the
  published version) and the build server status files (`build.json`,
  `deploy.json`, `running.json`). Shields returns one JSONPath-selected field; a
  missing field becomes `null`, never an error, and a transient error is retried
  once.

`f-droid.org` sends no CORS headers, so the browser reaches it only through
Shields. The build server cycle is global: it says which step is running and
when the last build and deploy ran, not which apps a run included.

Status files are read from `www.f-droid.org`, which serves the same bytes as the
apex host in a fraction of the time. A transient Shields error is retried once.

## Layout

- `public/core.js`: all fetching and derivation, no DOM code.
- `tests/core.test.mjs`: unit tests for the pure logic, no network.

## Tests

```sh
node --test
```

The tests cover version comparison, MR title parsing, app resolution, the
`deriveState` stages and ETA branches, and the Shields SVG parsing.

## Deploy

Cloudflare Workers serves the site directly from the repository:

- Worker `fdroid-watch`, built from `main` by Workers Builds
- no build command; static assets are `public/`
- custom domain `fdroid-watch.nextmiracle.eu`

`wrangler.jsonc` sets the Worker name and asset directory. Pushes to `main`
deploy automatically; the GitHub workflow only runs tests.

## Limits

- The ETA is a rough estimate from the current build cycle (last build duration
  plus deploy duration), not a statistical history. It assumes the next run
  takes about as long as the last one.
- The build server does not expose which apps a run included, so the build stage
  stays unconfirmed until the published version catches up.
- Shields can occasionally fail to reach f-droid.org. A transient failure is
  retried once, and if it persists the cycle is unavailable and the page says so
  instead of guessing.
