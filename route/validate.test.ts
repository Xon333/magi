import { expect, test } from "bun:test";
import {
  validateDispatch,
  type DispatchManifest,
  type DispatchProject,
  type DispatchState,
  type DispatchTarget,
  type DispatchThread,
  type RefusalCode,
} from "./index.ts";
import fixtureManifest from "./testdata/manifest.json";
import fixtureState from "./testdata/state.json";
import target from "./testdata/target.json";
import allowed from "./testdata/allow.json";

const manifest: DispatchManifest = fixtureManifest;
const state: DispatchState = fixtureState;
const [app, desk] = state.projects;
const [pin] = state.threads;
const [appRepository] = manifest.repositories;

function refusal(
  code: RefusalCode,
  proposed: DispatchTarget = target,
  routes: DispatchManifest = manifest,
  liveState: DispatchState = state,
) {
  const enforced = validateDispatch(proposed, routes, liveState);
  expect(enforced).toMatchObject({
    decision: "refuse", mode: "enforce", blocked: true, reason: { code },
  });
  expect(validateDispatch(proposed, routes, liveState, "shadow")).toEqual({
    ...enforced, mode: "shadow", blocked: false,
  });
}

test("binds a project ID or key to a canonical route and a pin on a separate host", () => {
  const { schema: _schema, ...verdict } = allowed;
  expect<unknown>(validateDispatch(target, manifest, state)).toEqual(verdict);
  expect<unknown>(validateDispatch({ ...target, project: " APP " }, manifest, state, "shadow")).toEqual({
    ...verdict, mode: "shadow",
  });
});

test("supports a repositoryless hub project on the default environment", () => {
  expect(validateDispatch({ project: "desk", environment: "host-a", path: "/workspace/desk" },
    manifest, state)).toMatchObject({
      decision: "allow", route: { repository: null, hub: "coordination", threadId: pin.threadId },
    });
});

test("resolves checkout aliases and requires opt-in for the installed identity", () => {
  const alias = "github.com/sample/app-old";
  const proposed = { ...target, repository: "sample/app-old" };
  const legacyState = {
    ...state, projects: [{ ...app, repositoryIdentity: { canonicalKey: alias } }, desk],
  };
  for (const liveState of [state, legacyState]) {
    expect(validateDispatch(proposed, manifest, liveState)).toMatchObject({
      decision: "allow", route: { repository: "github.com/sample/app" },
    });
  }
  refusal("repository_mismatch", proposed, {
    ...manifest,
    repositories: [{ ...appRepository, checkoutAliasIsProjectIdentity: false }],
  }, legacyState);
  refusal("wrong_host", { ...proposed, environment: "host-a" });
});

test("refuses unknown repositories, mismatched repositories and wrong hub selections", () => {
  refusal("unregistered_repository", { ...target, repository: "sample/other" });
  refusal("repository_mismatch", { ...target, repository: "sample/docs" });
  refusal("repository_mismatch", target, manifest, {
    ...state, projects: [{ ...app, repositoryIdentity: null }],
  });
  refusal("wrong_hub", { ...target, hub: "other" });
  refusal("wrong_hub", { ...target, threadId: "previous-owner" });
});

test("requires a live registered project with the declared root", () => {
  refusal("unregistered_project", { ...target, project: "unknown" });
  const changes: Partial<DispatchProject>[] = [
    { deletedAt: "2000-01-01" }, { archivedAt: "2000-01-01" },
    { environment: "host-a" }, { workspaceRoot: "/workspace/moved" },
  ];
  for (const change of changes) {
    refusal("unregistered_project", target, manifest, {
      ...state, projects: [{ ...app, ...change }],
    });
  }
  refusal("ambiguous_target", target, manifest, { ...state, projects: [app, app] });
});

test("requires a unique normalized root or exact same-host worktree", () => {
  const path = "/worktrees/app/feature";
  expect(validateDispatch({ ...target, path }, manifest, state)).toMatchObject({
    decision: "allow", route: { path },
  });
  for (const invalid of ["relative/path", `${path}/src`, "/worktrees/app/../feature",
    "/worktrees//app/feature", "/workspace/desk"]) {
    refusal("unregistered_root", { ...target, path: invalid });
  }
  refusal("ambiguous_target", { ...target, path }, manifest, {
    ...state, projects: [app, { ...desk, environment: "host-b", worktreePaths: [path] }],
  });
});

test("requires one active pin from the hub project and its environment", () => {
  const changes: Partial<DispatchThread>[] = [
    { archived: true }, { settled: true }, { pinned: false }, { projectId: app.id },
    { environment: "host-b" }, { threadId: "" }, { threadId: " \t" }, { title: "Unknown" },
  ];
  for (const change of changes) {
    refusal("unresolved_owner", target, manifest, { ...state, threads: [{ ...pin, ...change }] });
  }
  const renamed = { ...pin, title: "Dispatch desk (renamed)", threadId: "renamed-pin" };
  expect(validateDispatch(target, manifest, { ...state, threads: [renamed] })).toMatchObject({
    decision: "allow", route: { threadId: renamed.threadId },
  });
  refusal("ambiguous_target", target, manifest, { ...state, threads: [pin, renamed] });
});

test("refuses conflicting manifest selectors and repository routes", () => {
  refusal("ambiguous_target", target, {
    ...manifest, projects: { ...manifest.projects, "project-app": manifest.projects.desk },
  });
  refusal("ambiguous_target", target, {
    ...manifest, repositories: [...manifest.repositories, appRepository],
  });
  refusal("ambiguous_target", target, {
    ...manifest, repositories: [...manifest.repositories, {
      project: "other", repository: "github.com/sample/other", checkoutAlias: "github.com/sample/app",
    }],
  });
  refusal("ambiguous_target", { project: "desk", environment: "host-a", path: "/workspace/desk" }, {
    ...manifest, hubs: { ...manifest.hubs, other: manifest.hubs.coordination },
  });
});

test("refuses missing hub ownership or an inconsistent repository binding", () => {
  refusal("unresolved_owner", target, { ...manifest, hubs: {} });
  refusal("unresolved_owner", target, {
    ...manifest, hubs: { coordination: { project: "missing", pin: "Dispatch desk" } },
  });
  refusal("unresolved_owner", target, {
    ...manifest, repositories: [{ ...appRepository, repository: "github.com/sample/other" }],
  });
});
