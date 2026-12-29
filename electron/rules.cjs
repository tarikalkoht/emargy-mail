/**
 * Conditional mail rules evaluated against incoming or existing inbox messages.
 */
const { CATEGORIES } = require('./categorize.cjs');

const FIELDS = new Set(['from', 'to', 'subject']);
const OPS = new Set(['contains', 'equals', 'endsWith']);
const MOVE_ROLES = new Set(['archive', 'trash', 'junk']);

function sanitizeRule(input, id) {
  const name = String(input?.name || '').trim().slice(0, 80);
  if (!name) throw new Error('Rule name is required.');
  const conditions = (Array.isArray(input?.conditions) ? input.conditions : [])
    .map((c) => ({
      field: FIELDS.has(c?.field) ? c.field : 'from',
      op: OPS.has(c?.op) ? c.op : 'contains',
      value: String(c?.value || '').trim().slice(0, 200),
    }))
    .filter((c) => c.value);
  if (!conditions.length) throw new Error('Add at least one condition.');
  const rawActions = input?.actions || {};
  const actions = {
    markRead: Boolean(rawActions.markRead),
    flag: Boolean(rawActions.flag),
    category: CATEGORIES.includes(rawActions.category) ? rawActions.category : '',
    moveToRole: MOVE_ROLES.has(rawActions.moveToRole) ? rawActions.moveToRole : '',
  };
  // A folder by name, chosen on the phone; a role chosen here takes its place.
  const folder = actions.moveToRole ? '' : String(rawActions.moveToFolder || '').trim().slice(0, 200);
  if (folder) actions.moveToFolder = folder;
  if (!actions.markRead && !actions.flag && !actions.category && !actions.moveToRole && !actions.moveToFolder) {
    throw new Error('Choose at least one action for the rule.');
  }
  return {
    id: id || String(input?.id || ''),
    name,
    enabled: input?.enabled !== false,
    projectId: String(input?.projectId || 'all').slice(0, 64),
    match: input?.match === 'any' ? 'any' : 'all',
    conditions: conditions.slice(0, 10),
    actions,
  };
}

function testCondition(condition, message) {
  const raw = {
    from: `${message.from || ''} ${message.fromAddress || ''}`,
    to: `${message.to || ''}`,
    subject: `${message.subject || ''}`,
  }[condition.field] || '';
  const haystack = raw.toLowerCase();
  const needle = condition.value.toLowerCase();
  if (!needle) return false;
  if (condition.op === 'equals') {
    if (condition.field === 'from' && message.fromAddress) return message.fromAddress.toLowerCase() === needle;
    return haystack.trim() === needle;
  }
  if (condition.op === 'endsWith') {
    if (condition.field === 'from' && message.fromAddress) return message.fromAddress.toLowerCase().endsWith(needle);
    return haystack.trim().endsWith(needle);
  }
  return haystack.includes(needle);
}

function matchRule(rule, message) {
  if (!rule?.enabled || !rule.conditions?.length) return false;
  if (rule.projectId && rule.projectId !== 'all' && message.projectId !== rule.projectId) return false;
  return rule.match === 'any'
    ? rule.conditions.some((c) => testCondition(c, message))
    : rule.conditions.every((c) => testCondition(c, message));
}

function matchingRules(rules, message) {
  return (rules || []).filter((rule) => matchRule(rule, message));
}

module.exports = { sanitizeRule, matchRule, matchingRules, FIELDS, OPS, MOVE_ROLES };
