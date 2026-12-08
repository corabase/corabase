/**
 * Tests for the publisher half of `check-runtime-image.mjs`.
 *
 * The gate exists because 0.13.0 shipped a compose file naming an image that
 * only a hand-typed `gcloud builds submit` ever pushed. It counted a workflow
 * as a publisher when `/^\s*(push|release|schedule):/m` matched anywhere in it,
 * and `docker/build-push-action`'s own `push: true` input matches: both
 * workflows that push `corabase/server` are `workflow_dispatch` only, and the
 * gate read both as automatic. Moving the image push out of the release into
 * the manual repair workflow, the 0.13.0 failure again, stayed green.
 *
 * Releases here are dispatched by hand on purpose. So a publisher is the
 * release workflow (the one that publishes to npm, the run that makes the
 * version a compose file pins exist) or a workflow whose `on:` really names an
 * automatic event. A repair workflow is neither.
 *
 * Each case runs the real script against a copy of its real inputs, with the
 * workflows written here.
 *
 * Run: node --test tooling/scripts/test/runtime-image-publisher.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, copyFileSync, writeFileSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** Everything the script reads besides the workflows. */
const INPUTS = [
    "tooling/scripts/check-runtime-image.mjs",
    "packages/cli/templates/template/docker-compose.yml",
    "packages/cli/templates/eject/docker-compose.custom.yml",
    "infra/docker/docker-compose.selfhost.yml",
    "infra/docker/server.Dockerfile",
    "infra/charts/corabase/Chart.yaml",
    "infra/charts/corabase/values.yaml",
    "infra/cloudbuild-runtime.yaml",
    "packages/server/package.json",
    "packages/cli/package.json"
];

/** Run the gate in a copy of the repository's inputs holding `workflows` (name → text). */
function runWith(workflows) {
    const root = mkdtempSync(path.join(tmpdir(), "runtime-image-"));
    try {
        for (const rel of INPUTS) {
            mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
            copyFileSync(path.join(ROOT, rel), path.join(root, rel));
        }
        mkdirSync(path.join(root, ".github/workflows"), { recursive: true });
        for (const [name, text] of Object.entries(workflows)) {
            writeFileSync(path.join(root, ".github/workflows", name), text);
        }
        return spawnSync(process.execPath, [path.join(root, "tooling/scripts/check-runtime-image.mjs")], {
            cwd: root,
            encoding: "utf8"
        });
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

const DISPATCH = `on:
  workflow_dispatch:
    inputs:
      version:
        description: "Version to publish"
        required: true
`;

/** The job body that pushes the image and the chart, credentials checked first. */
const IMAGE_AND_CHART_STEPS = `      - name: Preflight
        env:
          DOCKERHUB_TOKEN: \${{ secrets.DOCKERHUB_TOKEN }}
        run: node tooling/scripts/dockerhub-push-access.mjs --require corabase/server
      - name: Publish to npm
        run: |
          pnpm -r publish --no-git-checks --access public
      - uses: docker/login-action@v3
        with:
          password: \${{ secrets.DOCKERHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: corabase/server:\${{ inputs.version }}
      - run: helm push /tmp/chart/corabase.tgz oci://registry-1.docker.io/corabase # infra/charts/corabase
`;

/** The gate's verdict on the image, colour codes and all. */
const NO_IMAGE_PUBLISHER = /tells a user to pull \S*corabase\/server\S*, but neither/;

const RELEASE_WITH_IMAGE = `name: Publish
${DISPATCH}
jobs:
  publish-stable:
    runs-on: ubuntu-latest
    steps:
${IMAGE_AND_CHART_STEPS}`;

/** The release, with the image push taken out of it. */
const RELEASE_WITHOUT_IMAGE = `name: Publish
${DISPATCH}
jobs:
  publish-stable:
    runs-on: ubuntu-latest
    steps:
      - name: Publish to npm
        run: |
          pnpm -r publish --no-git-checks --access public
      - run: helm push /tmp/chart/corabase.tgz oci://registry-1.docker.io/corabase # infra/charts/corabase
`;

/** A manual repair workflow: rebuilds the image of a version already released. */
const REPAIR = `name: Publish runtime image
${DISPATCH}
jobs:
  image:
    runs-on: ubuntu-latest
    steps:
      - uses: docker/login-action@v3
        with:
          password: \${{ secrets.DOCKERHUB_TOKEN }}
      - uses: docker/build-push-action@v6
        with:
          push: true
          tags: corabase/server:\${{ inputs.version }}
`;

test("the dispatch-only release workflow that pushes the image is its publisher", () => {
    const run = runWith({ "publish.yml": RELEASE_WITH_IMAGE, "publish-runtime-image.yml": REPAIR });
    assert.equal(run.status, 0, run.stdout + run.stderr);
});

test("an image pushed only by a manual repair workflow has no publisher", () => {
    const run = runWith({ "publish.yml": RELEASE_WITHOUT_IMAGE, "publish-runtime-image.yml": REPAIR });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, NO_IMAGE_PUBLISHER);
});

test("an image nothing pushes has no publisher", () => {
    const run = runWith({ "publish.yml": RELEASE_WITHOUT_IMAGE });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, NO_IMAGE_PUBLISHER);
});

test("a step input `push: true` is not a push trigger", () => {
    // The repair workflow alone, with no release at all: before, its
    // `push: true` read as `on: push` and it counted.
    const run = runWith({ "publish-runtime-image.yml": REPAIR });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, NO_IMAGE_PUBLISHER);
});

test("a workflow whose on: names push, in each spelling, is automatic", () => {
    const body = REPAIR.replace(DISPATCH, "ON\n").replace(/^name: .*\n/, "");
    const chart = `      - run: helm push /tmp/chart/corabase.tgz oci://registry-1.docker.io/corabase # infra/charts/corabase\n`;
    for (const on of ["on: push", "on: [pull_request, push]", "on:\n  push:\n    branches: [main]", "on:\n  - push"]) {
        const run = runWith({ "image.yml": `name: Image\n${body.replace("ON", on)}${chart}` });
        assert.equal(run.status, 0, `${on}\n${run.stdout}${run.stderr}`);
    }
});

test("a release that names its registry credentials only after npm publish fails", () => {
    // `pnpm -r publish` inside a `run: |` block, as the real release writes it.
    const late = RELEASE_WITH_IMAGE.replace(
        /      - name: Preflight\n[\s\S]*?--require corabase\/server\n/,
        "      - run: echo corabase/server\n"
    );
    const run = runWith({ "publish.yml": late });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /only AFTER publishing to npm/);
});

test("the repository's own workflows pass", () => {
    const workflows = {};
    for (const name of readdirSync(path.join(ROOT, ".github/workflows"))) {
        if (!/\.ya?ml$/.test(name)) continue;
        workflows[name] = readFileSync(path.join(ROOT, ".github/workflows", name), "utf8");
    }
    const run = runWith(workflows);
    assert.equal(run.status, 0, run.stdout + run.stderr);
});
