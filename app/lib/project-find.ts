type NamedProject = { id: string; title: string };
function normalizedName(value: string) {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/[\s_-]+/g," ").trim();
}
/** Search names only; keep the board's order as the tie-breaker without modifying it. */
export function findProjects<T extends NamedProject>(projects: T[], query: string): T[] {
  const normalized = normalizedName(query);
  if (!normalized) return [];
  const words = normalized.split(" ");
  return projects.map((project,index) => {
    const name = normalizedName(project.title);
    const score = name === normalized ? 0 : name.startsWith(normalized) ? 1 : name.includes(normalized) ? 2 : words.every((word) => name.includes(word)) ? 3 : -1;
    return { project,index,score };
  }).filter((item) => item.score >= 0).sort((a,b) => a.score-b.score || a.index-b.index).map((item) => item.project);
}
