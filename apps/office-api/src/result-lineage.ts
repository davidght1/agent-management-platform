import type { OfficeStore } from './store.js';

/**
 * Walk each linear history once, from its latest candidate to its oldest result.
 * Only an accepted descendant supersedes an old review; draft work is not proof
 * that the requested changes have been delivered. IDs and old statuses stay intact.
 */
export function resultLineage(store: OfficeStore, projectId: string) {
  return {
    sql: `WITH RECURSIVE result_lineage(id,supersedes_result_id,replacement_result_id,superseded_by_result_id,latest_accepted_id) AS (
      SELECT r.id,r.supersedes_result_id,NULL,NULL,CASE WHEN r.status='accepted' THEN r.id ELSE NULL END
      FROM project_results r JOIN projects owner ON owner.id=r.project_id
      WHERE r.project_id=? AND owner.owner_id=?
        AND NOT EXISTS(SELECT 1 FROM project_results child WHERE child.project_id=r.project_id AND child.supersedes_result_id=r.id)
      UNION ALL
      SELECT parent.id,parent.supersedes_result_id,child.id,child.latest_accepted_id,
        COALESCE(child.latest_accepted_id,CASE WHEN parent.status='accepted' THEN parent.id ELSE NULL END)
      FROM result_lineage child JOIN project_results parent ON parent.id=child.supersedes_result_id
      WHERE parent.project_id=?
    )`,
    values: [projectId, store.ownerId, projectId],
  };
}
