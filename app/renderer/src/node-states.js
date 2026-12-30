(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LoopNodeStates = api;
})(typeof globalThis === 'object' ? globalThis : this, () => {
  const customId = value => typeof value === 'string' && /^custom_[a-zA-Z0-9_-]{1,80}$/.test(value);
  const RESERVED_NAMES = new Set(['未完成', '待确认', '已完成']);

  function normalizeDefinitions(value) {
    const ids = new Set(), names = new Set(RESERVED_NAMES);
    return (Array.isArray(value) ? value : []).filter(item => {
      if (!customId(item?.id) || ids.has(item.id) || typeof item.name !== 'string') return false;
      const name = item.name.trim().toLocaleLowerCase();
      if (!name || names.has(name)) return false;
      ids.add(item.id);
      names.add(name);
      return true;
    }).map(item => ({ id: item.id, name: item.name.trim(), color: /^#[0-9a-f]{6}$/i.test(item.color) ? item.color : '#81735e' }));
  }

  // Resolve aliases before filtering definitions. Reading an older workspace
  // must not mutate the original payload or rewrite unrelated history fields.
  function migrateDuplicateBuiltInStates(data) {
    if (!Array.isArray(data?.nodeStates)) return data;
    const aliases = new Set(data.nodeStates.filter(item =>
      customId(item?.id) && typeof item.name === 'string' && item.name.trim() === '待确认'
    ).map(item => item.id));
    if (!aliases.size) return data;

    const node = item => {
      if (!item || typeof item !== 'object') return item;
      const result = { ...item };
      if (aliases.has(item.status)) result.status = 'review';
      if (Array.isArray(item.children)) result.children = item.children.map(node);
      return result;
    };
    const task = item => Array.isArray(item?.nodes) ? { ...item, nodes: item.nodes.map(node) } : item;
    const archived = entry => {
      if (entry?.kind === 'node') return { ...entry, record: node(entry.record) };
      if (entry?.kind === 'task' || entry?.kind === 'quick') return { ...entry, record: task(entry.record) };
      if (entry?.kind === 'group' && Array.isArray(entry.members)) return { ...entry, members: entry.members.map(member =>
        member?.record ? { ...member, record: task(member.record) } : member) };
      return entry;
    };
    const status = value => aliases.has(value?.id ?? value) ? { id: 'review', title: '待确认' } : value;
    const activity = event => {
      if (event?.targetKind !== 'node' || !Array.isArray(event.changes)) return event;
      return { ...event, changes: event.changes.map(change => change?.field === 'status'
        ? { ...change, before: status(change.before), after: status(change.after) } : change) };
    };
    const result = { ...data, nodeStates: data.nodeStates.filter(item => !aliases.has(item?.id)) };
    if (Array.isArray(data.tasks)) result.tasks = data.tasks.map(task);
    if (Array.isArray(data.recentlyDeleted)) result.recentlyDeleted = data.recentlyDeleted.map(archived);
    if (Array.isArray(data.taskActivity)) result.taskActivity = data.taskActivity.map(activity);
    return result;
  }

  const normalizeStatus = value => value === 'done' || value === 'review' || customId(value) ? value : 'todo';
  return { normalizeDefinitions, normalizeStatus, customId, migrateDuplicateBuiltInStates };
});
