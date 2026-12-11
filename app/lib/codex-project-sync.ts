export type CodexProjectRecord = {
  id?: string | null;
  name: string;
  root: string;
  roots?: string[];
};

export type ProjectWorkstream = {
  id: string;
  title: string;
  subtitle: string;
  status?: string;
  badge?: string;
};

function normalizedRoot(value: string | null | undefined) {
  return value?.trim().replace(/\/+$/, "") || null;
}

function normalizedName(value: string) {
  return value.trim().toLocaleLowerCase();
}

function stableRootHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

function generatedWorkstreamId(project: CodexProjectRecord, usedIds: Set<string>) {
  const identity = project.id?.trim() || stableRootHash(project.root);
  const base = `codex-project-${identity}`;
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  return candidate;
}

/**
 * Mirror Codex Projects while retaining an existing AgentTempo Project ID when
 * its saved path or unique name already represents the same Project. Stable IDs
 * preserve the user's board lane, Session choices, ordering, and unread state.
 */
export function reconcileCodexProjects(
  workstreams: ProjectWorkstream[],
  savedRoots: Record<string, string>,
  codexProjects: CodexProjectRecord[],
) {
  const usedIds = new Set<string>();
  const nextRoots: Record<string, string> = {};
  const byRoot = new Map<string, ProjectWorkstream[]>();
  const byName = new Map<string, ProjectWorkstream[]>();

  workstreams.forEach((workstream) => {
    const root = normalizedRoot(savedRoots[workstream.id]);
    if (root) byRoot.set(root, [...(byRoot.get(root) ?? []), workstream]);
    const name = normalizedName(workstream.title);
    if (name) byName.set(name, [...(byName.get(name) ?? []), workstream]);
  });

  const mirrored = codexProjects.map((project) => {
    const root = normalizedRoot(project.root) ?? project.root;
    const nameMatches = byName.get(normalizedName(project.name)) ?? [];
    const rootMatches = byRoot.get(root) ?? [];
    const existing = nameMatches.find((item) => !usedIds.has(item.id))
      ?? rootMatches.find((item) => !usedIds.has(item.id));
    const id = existing?.id ?? generatedWorkstreamId(project, usedIds);
    usedIds.add(id);
    nextRoots[id] = root;
    return {
      ...(existing ?? {}),
      id,
      title: project.name.trim(),
      subtitle: root,
      status: existing?.status ?? "focus",
      badge: existing?.badge ?? "No sessions linked",
    };
  });

  return {
    workstreams: mirrored,
    workstreamProjectRoots: nextRoots,
    activeIds: mirrored.map((item) => item.id),
    retiredIds: workstreams.filter((item) => !usedIds.has(item.id)).map((item) => item.id),
  };
}
