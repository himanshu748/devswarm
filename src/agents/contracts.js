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

export function validateReview(review) {
  requireValue(['pass', 'fail'].includes(review?.verdict), 'review.verdict', 'pass or fail');
  list(review.issues, 'review.issues', (issue, path) => {
    target(issue?.target, path + '.target');
    requireValue(['high', 'medium', 'low'].includes(issue.severity), path + '.severity', 'high, medium or low');
    strings(issue, path, ['description']);
  });
  const hasHigh = review.issues.some(issue => issue.severity === 'high');
  if (review.verdict === 'fail') {
    requireValue(hasHigh, 'review.issues', 'a high severity issue for fail');
  } else {
    requireValue(!hasHigh, 'review.issues', 'no high severity issues for pass');
  }
}
