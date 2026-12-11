import type { CodexProjectRecord } from "./codex-project-sync.ts";

function rootPath(value: string | null | undefined) {
  return value?.trim().replace(/\/+$/, "") || null;
}

/** Activity can promote an existing placement, never infer a second placement. */
export function sessionPromotionProject(
  cwd: string | null | undefined,
  projects: CodexProjectRecord[],
  existingIds: ReadonlySet<string>,
  primaryId: string | undefined,
  workstreams: { id: string; title: string }[],
  projectRoots: Record<string, string>,
): string | null {
  const validIds = new Set(workstreams.map((item) => item.id));
  if (primaryId && validIds.has(primaryId)) return primaryId;
  const linkedIds = [...existingIds].filter((id) => validIds.has(id));
  // Saved membership is authoritative even if a drive is offline, Codex has
  // not loaded its registry, or the conversation still has its original cwd.
  if (linkedIds.length > 0) return linkedIds[0];

  const directory = rootPath(cwd);
  if (!directory) return null;
  const candidates = projects.flatMap((project) => {
    const roots = [...new Set([project.root, ...(project.roots ?? [])]
      .map(rootPath).filter((root): root is string => Boolean(root)))];
    const matchingRoots = roots.filter((root) => directory === root || directory.startsWith(`${root}/`));
    if (matchingRoots.length === 0) return [];
    const longestRoot = matchingRoots.sort((a, b) => b.length - a.length)[0];
    const workstream = workstreams.find((item) => item.title.trim().toLocaleLowerCase() === project.name.trim().toLocaleLowerCase())
      ?? workstreams.find((item) => rootPath(projectRoots[item.id]) === rootPath(project.root));
    if (!workstream) return [];
    return [{
      workstreamId: workstream.id,
      rootLength: longestRoot.length,
      rootNameMatch: project.name.trim().toLocaleLowerCase() === longestRoot.split("/").filter(Boolean).at(-1)?.toLocaleLowerCase(),
    }];
  });
  return candidates.sort((a, b) => b.rootLength - a.rootLength
    || Number(b.rootNameMatch) - Number(a.rootNameMatch))[0]?.workstreamId ?? null;
}
