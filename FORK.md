# marcelocantos/playwright: secret redaction fork

This fork of https://github.com/microsoft/playwright masks passwords and
other obvious secrets in the HTML report, in trace.zip and, if you turn it
on, in recorded HAR files.

> **Warning.** Redaction is partial. Masked artifacts can still hold secrets
> in screenshots, videos, page text, URLs, response bodies and the other
> places listed under [Known gaps](#known-gaps). Treat reports, traces and
> HAR files as sensitive. Do not share them more widely because of this fork.

- Maintained branch: `redact-secrets` (the fork's default branch).
- `main` is a plain copy of upstream `main`, kept only for reference. It
  carries no fork changes.
- Nothing from this fork is published to npm.

## What is masked

Each masked value is replaced with `<redacted>`.

**Detected while the test runs** (library and test runner, on by default):

- Text passed to `fill`, `type` and `pressSequentially`, when the target
  element is one of the following, after `<label>` retargeting:
  - `input[type=password]`;
  - an input whose `autocomplete` includes `current-password` or
    `new-password`;
  - an input that matches a selector in `redact.selectors`.

  The text is masked in the call log, in error messages, in the trace's
  action params and in the HTML report's step titles.
- The value of those inputs in trace DOM snapshots.
- In the trace network log:
  - the `Authorization`, `Proxy-Authorization`, `Cookie` and `Set-Cookie`
    headers;
  - all cookie values;
  - in form-encoded and JSON request bodies, the values of fields named
    like `password`, `passwd`, `pwd`, `pass`, `passphrase`, `secret`,
    `token`, `api_key` or `otp`.

**Declared values** (test runner only, scrubbed in the worker):

- Every string or regex in `use.redact.values`.
- Values of environment variables whose names contain `TOKEN`, `SECRET`,
  `PASSWORD`, `PASSWD` or `API_KEY`, when they are at least 8 characters
  long. This is on by default; turn it off with `redact: { env: false }`.

Declared values are masked in step titles and params, in error messages and
in every text file inside trace.zip.

**HAR** (`recordHar`): the same header, cookie and body masking, only with
`redact: { har: true }`. It is off by default because `routeFromHAR`
replays the recorded headers, including `Set-Cookie`.

## Config

```ts
// Library
const context = await browser.newContext({
  redact: {
    selectors: ['[data-secret]'],  // more inputs to treat like password fields
    har: true,                     // also mask recordHar output
  },
});

// Test runner: playwright.config.ts
export default defineConfig({
  use: {
    redact: {
      selectors: ['[data-secret]'],
      har: true,
      values: [process.env.MY_API_KEY!, /sk-[A-Za-z0-9]{20,}/],
      env: true,                   // default
    },
  },
});
```

## Known gaps

These still leak:

- Screenshots, videos and the screencast.
- Arguments to assertions (for example `toHaveValue(password)`),
  `evaluate` and `setContent`.
- Response bodies, URLs and query strings, page text and console messages.
- Test source code: when a password is written into a spec, the report's
  code snippets and the trace's source files show it.
- Text typed with `page.keyboard.type` or `insertText`.
- Network bodies in other formats (multipart, GraphQL variables with
  unusual names, binary), and fields whose names do not look secret.
- Passwords caught only at run time (not declared in `values`) still reach
  reporters that print steps as they start: the list reporter, blob
  reports and UI mode's live view. Declaring the value closes this.
- Trace files on disk while a UI-mode run is still live.
- Library users without the test runner get only run-time detection and
  network masking, not declared values.
- The Python, Java and .NET clients get masked traces and call logs, but
  their own reporters do not read the server's list of masked params.

## Using the fork

Build the fork and pack its three npm packages:

```sh
git clone -b redact-secrets https://github.com/marcelocantos/playwright
cd playwright
npm ci
npm run build
mkdir -p ../pw-redact
for p in playwright-core playwright playwright-test; do
  node utils/pack_package.js $p ../pw-redact/$p.tgz
done
```

In the project that uses it, point `@playwright/test` at the tarballs. The
`overrides` are needed because the packages depend on each other at an
exact version:

```json
{
  "devDependencies": {
    "@playwright/test": "file:../pw-redact/playwright-test.tgz"
  },
  "overrides": {
    "playwright": "file:../pw-redact/playwright.tgz",
    "playwright-core": "file:../pw-redact/playwright-core.tgz"
  }
}
```

Then run `npx playwright install` to download the browsers that build
expects.

For a stable build, check out a tag such as `v1.65.2-redact.1` instead of
the branch (see the next section).

## Sync process

The fork is three commits on top of upstream: tests, the change, and this
file. The fork stays as that short series of commits on top of an
upstream base, so that each sync shows the whole change and conflicts are
resolved in one place.

**Base.** The current base is upstream release tag **v1.65.2**. The fork
was first written on upstream `main` at `84c492919` (1.66.0-next) and
rebased onto v1.65.2 on 2026-12-02; the pre-rebase head is kept as the tag
`backup/redact-secrets-pre-1.65.2`. The fork follows **upstream release tags**.
Upstream cuts each release on a `release-1.NN` branch, so a release tag is
not an ancestor of `main`. Rebasing the series onto the tag is the clean way
to move to it. Merging a release tag into a `main`-based branch would pull
in upstream's cherry-picks twice and bury the fork's change.

**Steps, for an upstream tag `vX.Y.Z`:**

1. Fetch: `git fetch upstream --tags`.
2. Rebase the series onto the tag on a scratch branch:

   ```sh
   old_base=v1.65.2  # the tag the series currently sits on
   git switch -c sync/vX.Y.Z redact-secrets
   git rebase --onto vX.Y.Z "$old_base"
   ```

   Resolve conflicts, then regenerate the generated files. In the v1.65.2
   sync every conflict was an upstream `main` feature next to a fork
   addition (`locateOnlyVisible`, `SerializedFS.removeFile`): keep the
   tag's side and add only the fork's lines. Take the tag's side of the
   generated files and regenerate them:

   ```sh
   node utils/generate_channels.js && node utils/generate_types/index.js
   ```

   Keep the `since: v1.66` markers in the docs unless upstream has already
   released a later version, then bump them to the next version.
3. Run the gate below. Do not move the branch until it passes.
4. Publish:

   ```sh
   git tag -a vX.Y.Z-redact.1 -m "redaction fork on vX.Y.Z"
   git push origin vX.Y.Z-redact.1
   git push --force-with-lease=redact-secrets origin sync/vX.Y.Z:redact-secrets
   ```

   The branch is force-pushed on every sync, so anyone who needs a stable
   reference should use the tags, which never move. A fix to a synced
   release gets the next tag number (`-redact.2`).

Upstream `main` can be followed the same way between releases
(`git rebase upstream/main`), but only release tags get a `-redact.N` tag.

## Gate

The fork is current only after all of these pass on the rebased branch.
Run them with an environment variable like `GATE_DUMMY_TOKEN=gate-dummy-token-value`
set, so that environment-variable masking is active. The value must not
overlap the secrets used by the redaction tests (`hunter2-Pa55word`,
`key-0123456789abcdef`, `tok-0123456789abcdef`), or it masks part of
them first and their assertions fail. Running with such a variable is how
the cycle bug in step params was found.

Long runs go through pueue:

```sh
export GATE_DUMMY_TOKEN=gate-dummy-token-value
npm ci && npm run build
npx playwright install chromium chromium-headless-shell

# 1. The 13 redaction tests: 9 library, 4 test runner. All must pass.
npm run ctest -- tests/library/redact.spec.ts
npm run ttest -- tests/playwright-test/redact.spec.ts

# 2. Affected suites.
npm run ctest -- tests/library/tracing.spec.ts tests/library/har.spec.ts \
  tests/library/browsercontext-har.spec.ts tests/library/har-websocket.spec.ts \
  tests/library/trace-viewer.spec.ts tests/library/browsercontext-basic.spec.ts \
  tests/library/inspector tests/page/page-fill.spec.ts \
  tests/page/elementhandle-type.spec.ts tests/page/elementhandle-press.spec.ts \
  tests/page/page-keyboard.spec.ts tests/page/retarget.spec.ts \
  tests/page/locator-misc-2.spec.ts
npm run ttest

# 3. Static checks.
npm run tsc && npm run eslint && npm run doc && npm run check-deps
```

A failure in step 2 counts against the fork only when the same test passes
on the plain upstream tag. Rerun any failing test files alone, and then
on a checkout of `vX.Y.Z` with the same environment. Record the result of
that comparison in the tag message.
