// Predicate is evaluated in the same D1 statement as each protected write.
// j is the frozen export job; c is its admitted principal credential.
export const exportAuthority = `c.id=j.principal AND c.revoked=0 AND c.expires_at>?
  AND json_type(j.request_json,'$.bounds.experimentIds')='array'
  AND json_array_length(j.request_json,'$.bounds.experimentIds') BETWEEN 1 AND 32
  AND NOT EXISTS (SELECT 1 FROM json_each(j.request_json,'$.bounds.experimentIds') scope
    WHERE typeof(scope.value)<>'text' OR NOT EXISTS (
      SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='read'
    ) OR NOT EXISTS (
      SELECT 1 FROM permissions p WHERE p.credential_id=c.id AND p.experiment_id=scope.value AND p.action='export'
    ))`;
