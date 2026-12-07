import { posix } from "node:path";

export type DispatchTarget = {
  project: string;
  repository?: string;
  environment: string;
  path: string;
  hub?: string;
  threadId?: string;
};

export type DispatchManifest = {
  defaultEnvironment: string;
  hubs: Readonly<Record<string, {
    project: string;
    pin: string;
    pinAliases?: readonly string[];
  }>>;
  projects: Readonly<Record<string, {
    id: string;
    path: string;
    repository: string | null;
    environment?: string;
    hub?: string;
  }>>;
  repositories: readonly {
    project: string;
    repository: string;
    hub?: string;
    checkoutAlias?: string;
    checkoutAliasIsProjectIdentity?: boolean;
  }[];
};

export type DispatchProject = {
  id: string;
  workspaceRoot: string;
  environment: string;
  deletedAt?: string | null;
  archivedAt?: string | null;
  repositoryIdentity?: { canonicalKey?: string } | null;
  worktreePaths?: readonly string[];
};

export type DispatchThread = {
  threadId: string;
  projectId: string;
  title: string;
  environment: string;
  pinned: boolean;
  settled: boolean;
  archived?: boolean;
};

export type DispatchState = {
  projects: readonly DispatchProject[];
  threads: readonly DispatchThread[];
};

export type CanonicalRoute = {
  repository: string | null;
  projectKey: string;
  projectId: string;
  workspaceRoot: string;
  environment: string;
  hub: string;
};

export type RefusalCode =
  | "ambiguous_target"
  | "unregistered_project"
  | "unregistered_root"
  | "unregistered_repository"
  | "repository_mismatch"
  | "wrong_host"
  | "wrong_hub"
  | "unresolved_owner";

export type DispatchMode = "shadow" | "enforce";

export type DispatchVerdict = { mode: DispatchMode } & (
  | {
      decision: "allow";
      blocked: false;
      route: CanonicalRoute & { path: string; threadId: string };
    }
  | {
      decision: "refuse";
      blocked: boolean;
      reason: { code: RefusalCode; message: string };
      route: CanonicalRoute | null;
    }
);

export function validateDispatch(
  target: DispatchTarget,
  manifest: DispatchManifest,
  state: DispatchState,
  mode: DispatchMode = "enforce",
): DispatchVerdict {
  const refuse = (
    code: RefusalCode,
    message: string,
    route: CanonicalRoute | null = null,
  ): DispatchVerdict => ({
    decision: "refuse",
    mode,
    blocked: mode !== "shadow",
    reason: { code, message },
    route,
  });

  const selector = target.project.trim();
  const bindings = Object.entries(manifest.projects).filter(
    ([key, binding]) => key === selector.toLowerCase() || binding.id === selector,
  );
  if (bindings.length > 1) return refuse("ambiguous_target", "Pass a unique registered project ID.");
  const [projectKey, binding] = bindings[0] ?? [];
  if (!projectKey || !binding) {
    return refuse("unregistered_project", "Use a project key or ID from the manifest.");
  }

  const repositories = manifest.repositories.filter((entry) => entry.project === projectKey);
  if (repositories.length > 1) {
    return refuse("ambiguous_target", "Resolve the conflicting repository routes in the manifest.");
  }
  const repository = repositories[0];
  const hubKeys = Object.keys(manifest.hubs);
  const owners = hubKeys.filter((hub) => {
    const declared = repository?.hub ?? binding.hub;
    return declared ? declared === hub : manifest.hubs[hub].project === projectKey;
  });
  if (owners.length > 1) return refuse("ambiguous_target", "Resolve the project's hub ownership.");
  const hub = owners[0];
  if (!hub || (repository?.repository ?? null) !== binding.repository) {
    return refuse("unresolved_owner", "Declare the project's repository and hub in the manifest.");
  }

  const route: CanonicalRoute = {
    repository: repository?.repository ?? null,
    projectKey,
    projectId: binding.id,
    workspaceRoot: binding.path,
    environment: binding.environment ?? manifest.defaultEnvironment,
    hub,
  };
  if (target.repository !== undefined) {
    const slug = target.repository.trim().toLowerCase();
    const identity = slug.startsWith("github.com/") ? slug : `github.com/${slug}`;
    const matches = manifest.repositories.filter(
      (entry) => entry.repository === identity || entry.checkoutAlias === identity,
    );
    if (matches.length > 1) {
      return refuse(
        "ambiguous_target",
        "Resolve the repository's conflicting routes in the manifest.",
        route,
      );
    }
    if (!matches.length) {
      return refuse(
        "unregistered_repository",
        "Use a repository slug or checkout alias from the manifest.",
        route,
      );
    }
    if (matches[0] !== repository) {
      return refuse(
        "repository_mismatch",
        "Use the project bound to the requested repository.",
        route,
      );
    }
  }
  if (target.environment !== route.environment) {
    return refuse("wrong_host", `Dispatch ${projectKey} on ${route.environment}.`, route);
  }
  if (target.hub !== undefined && target.hub !== hub) {
    return refuse("wrong_hub", `Use the ${hub} hub for ${projectKey}.`, route);
  }

  const projects = state.projects.filter(
    (project) =>
      project.environment === route.environment &&
      project.deletedAt == null &&
      project.archivedAt == null,
  );
  const registered = projects.filter(({ id }) => id === binding.id);
  if (registered.length > 1) {
    return refuse(
      "ambiguous_target",
      "Resolve the duplicate project ID on the target host.",
      route,
    );
  }
  const project = registered[0];
  if (!project || project.workspaceRoot !== binding.path) {
    return refuse(
      "unregistered_project",
      "Verify the live project ID and root on the declared host.",
      route,
    );
  }
  const installedRepository = project.repositoryIdentity?.canonicalKey ?? null;
  const acceptedAlias =
    repository?.checkoutAliasIsProjectIdentity === true &&
    repository.checkoutAlias !== undefined &&
    repository.checkoutAlias === installedRepository;
  if (installedRepository !== binding.repository && !acceptedAlias) {
    return refuse(
      "repository_mismatch",
      "Verify the registered checkout's canonical repository identity.",
      route,
    );
  }

  const path = target.path;
  const rootMessage = "Use the registered root or a verified worktree of this project.";
  if (!posix.isAbsolute(path) || posix.normalize(path) !== path) {
    return refuse("unregistered_root", rootMessage, route);
  }
  const pathOwners = projects.filter(
    (entry) => entry.workspaceRoot === path || entry.worktreePaths?.includes(path),
  );
  if (pathOwners.length > 1) {
    return refuse(
      "ambiguous_target",
      "Resolve the checkout's conflicting project registrations.",
      route,
    );
  }
  if (pathOwners[0] !== project) {
    return refuse("unregistered_root", rootMessage, route);
  }

  const hubBinding = manifest.hubs[hub];
  const hubProject = Object.hasOwn(manifest.projects, hubBinding.project)
    ? manifest.projects[hubBinding.project]
    : undefined;
  if (!hubProject) {
    return refuse("unresolved_owner", "Declare the hub's project in the manifest.", route);
  }
  const hubEnvironment = hubProject.environment ?? manifest.defaultEnvironment;
  const pins = state.threads.filter(
    (thread) =>
      thread.environment === hubEnvironment &&
      thread.projectId === hubProject.id &&
      (thread.title === hubBinding.pin || hubBinding.pinAliases?.includes(thread.title)) &&
      thread.pinned &&
      !thread.settled &&
      !thread.archived,
  );
  if (pins.length > 1) {
    return refuse(
      "ambiguous_target",
      `Resolve the duplicate active pins for the ${hub} hub.`,
      route,
    );
  }
  const threadId = pins[0]?.threadId;
  if (!threadId?.trim()) {
    return refuse(
      "unresolved_owner",
      `Read the active ${hub} hub pin on ${hubEnvironment}.`,
      route,
    );
  }
  if (target.threadId !== undefined && target.threadId !== threadId) {
    return refuse("wrong_hub", `Use the active ${hub} hub thread.`, route);
  }

  return { decision: "allow", mode, blocked: false, route: { ...route, path, threadId } };
}
