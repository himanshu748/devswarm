// Check new model replies inside chat's validation step, before fallback is lost.
function requireValue(ok, path, expected) {
  if (!ok) throw new Error(`Invalid ${path}: expected ${expected}`);
}

function strings(value, path, keys) {
  for (const key of keys) {
    requireValue(typeof value?.[key] === 'string' && value[key].trim(), `${path}.${key}`, 'a nonempty string');
  }
}

function list(value, path, check) {
  requireValue(Array.isArray(value), path, 'an array');
  value.forEach((entry, i) => check(entry, `${path}[${i}]`));
}

function target(value, path) {
  requireValue(value === 'frontend' || value === 'backend', path, 'frontend or backend');
}

export function validatePlan(plan) {
  strings(plan, 'plan', ['name', 'summary']);
  list(plan.entities, 'plan.entities', (entity, path) => {
    strings(entity, path, ['name']);
    list(entity.fields, path + '.fields', (field, key) => strings(field, key, ['name', 'type', 'rules']));
  });
  list(plan.api, 'plan.api', (route, path) => strings(route, path, ['method', 'path', 'description']));
  list(plan.pages, 'plan.pages', (page, path) => strings(page, path, ['name', 'description']));
  list(plan.sections, 'plan.sections', (section, path) => strings(section, path, ['name', 'purpose']));
}

export function validateScope(scope) {
  list(scope?.targets, 'scope.targets', target);
  requireValue(scope.targets.length, 'scope.targets', 'at least one target');
  strings(scope, 'scope', ['change_summary']);
  requireValue(typeof scope.contract_changed === 'boolean', 'scope.contract_changed', 'a boolean');
  validatePlan(scope.plan);
}

// Values the plan format asks for that a plan saved by an older version can lack.
const FILLED_IN = new Set(['api', 'entities', 'fields', 'type', 'rules', 'description']);
// Where they belong: the plan itself (no key) and the entries of these lists. The
// same names inside a route's body are ordinary properties.
const PLAN_LEVELS = new Set([undefined, 'api', 'entities', 'fields']);

function differs(saved, updated, key) {
  if (Array.isArray(saved) && Array.isArray(updated)) {
    const rest = [...updated];
    return saved.length !== updated.length || saved.some(entry => {
      const match = rest.findIndex(other => !differs(entry, other, key));
      if (match >= 0) rest.splice(match, 1);
      return match < 0;
    });
  }
  if (saved && updated && typeof saved === 'object' && typeof updated === 'object') {
    return Object.keys({ ...saved, ...updated }).some(name =>
      !(saved[name] === undefined && FILLED_IN.has(name) && PLAN_LEVELS.has(key)) && differs(saved[name], updated[name], name));
  }
  if (key === 'method') return String(saved).toUpperCase() !== String(updated).toUpperCase();
  return saved !== updated;
}

// The contract is what plan.api and plan.entities say. A route, entity or field
// that is added, removed or worded differently changes it. The order of
// properties and list entries, the letter case of a method and the rest of the
// plan (pages, sections, design) do not, nor does filling in a value that an
// older saved plan lacks.
export function contractChanged(saved, updated) {
  return differs({ api: saved.api, entities: saved.entities }, { api: updated.api, entities: updated.entities });
}

// The plans decide whether the contract changed, not the model's flag. Without
// the backend in targets, a changed contract would be saved with a server that
// does not follow it. The flag only counts for a saved plan with no api or
// entities to compare with.
export function reconcileScope(scope, saved) {
  const comparable = saved.api !== undefined && saved.entities !== undefined;
  const contract_changed = contractChanged(saved, scope.plan) || (!comparable && scope.contract_changed);
  const targets = contract_changed && !scope.targets.includes('backend') ? [...scope.targets, 'backend'] : scope.targets;
  return { ...scope, targets, contract_changed };
}

export function validateReview(review) {
  requireValue(['pass', 'fail'].includes(review?.verdict), 'review.verdict', 'pass or fail');
  list(review.issues, 'review.issues', (issue, path) => {
    target(issue?.target, path + '.target');
    requireValue(['high', 'medium', 'low'].includes(issue.severity), path + '.severity', 'high, medium or low');
    strings(issue, path, ['description']);
  });
  if (review.verdict === 'fail') {
    requireValue(review.issues.some(issue => issue.severity === 'high'), 'review.issues', 'a high severity issue for fail');
  }
}
