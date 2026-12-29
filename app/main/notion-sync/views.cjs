const { pageId, rich, title } = require("./api.cjs");
const { syncError } = require("./persistence.cjs");

// Views use their documented API version without changing the sync protocol.
const viewVersion = "2026-12-01";
const managedGroup = "Loop Group Name";
const projectionMarker = "Loop sync group display name (managed)";
const definitions = {
  tasks: { name: "任务看板", type: "board", kind: "task", columns: ["Name", "Status", "Priority", "Deadline", managedGroup] },
  inbox: { name: "Loop 收件箱", type: "table", kind: "inbox", columns: ["Name", "Markdown", "Type"] },
  notes: { name: "知识笔记", type: "table", kind: "note", columns: ["Name", "Markdown"] },
};
const viewOptions = { version: viewVersion };
const databaseUrl = id => "https://www.notion.so/" + id.replaceAll("-", "");
const rowText = (row, key) => title(row.properties?.[key]?.rich_text);

function condition(field, type, value) {
  return { property: field.id, [type]: { equals: value } };
}

function matchingFilter(filter, properties, kind) {
  const conditions = filter?.and;
  if (!Array.isArray(conditions) || conditions.length !== 2) return false;
  const type = conditions.find(item => [properties.Type.id, "Type"].includes(item.property));
  const deleted = conditions.find(item => [properties.Deleted.id, "Deleted"].includes(item.property));
  return type?.select?.equals === kind && deleted?.checkbox?.equals === false;
}

async function groupProjection(api, source, remote, ledger) {
  let properties = source.properties;
  if (!properties[managedGroup]) {
    const updated = await api.request("/data_sources/" + source.id, {
      ...viewOptions, method: "PATCH", body: { properties: { [managedGroup]: { rich_text: {}, description: projectionMarker } } },
    });
    properties = updated.properties;
  }
  const column = properties?.[managedGroup];
  if (column?.type !== "rich_text" || column.description !== projectionMarker) return null;

  const rows = [...(await remote.scan(source, ledger.entries || {}, ledger.operations || {})).values()];
  const groups = new Map(rows.filter(item => item.record?.kind === "group" && item.record.value)
    .map(({ record }) => [record.id, record.value.title]));
  for (const { row, record } of rows) {
    if (record?.kind !== "task" || !record.value || !rowText(row, "Loop Key")) continue;
    const groupId = record.value.groupId;
    const name = groups.get(groupId) || (groupId ? "" : "未分组");
    if (rowText(row, managedGroup) === name) continue;
    await api.request("/pages/" + row.id, { method: "PATCH", body: {
      properties: { [managedGroup]: { rich_text: rich(name) } },
    } });
  }
  return column;
}

async function openNotionView({ mode, api, remote, ledger, source, persist, openExternal }) {
  const definition = definitions[mode];
  const databaseId = pageId(ledger.databaseId);
  if (!definition || !databaseId) throw syncError("NOTION_VIEW_UNAVAILABLE");
  const url = databaseUrl(databaseId);
  const openDatabase = () => openExternal(url);
  try {
    const properties = source.properties;
    if (![properties.Type?.id, properties.Deleted?.id, properties.Status?.id].every(Boolean)) throw syncError("NOTION_VIEW_UNAVAILABLE");
    const filter = { and: [condition(properties.Type, "select", definition.kind), condition(properties.Deleted, "checkbox", false)] };
    const listed = await api.list("/views?database_id=" + databaseId, null, viewOptions);
    const named = [];
    for (const reference of listed) {
      const id = pageId(reference.id);
      if (!id) continue;
      const view = await api.request("/views/" + id, viewOptions);
      if (view.name === definition.name) named.push(view);
    }
    ledger.views ??= {};
    const stored = ledger.views[mode] || {};
    if (named.length > 1 || named.length === 1 && (named[0].type !== definition.type
        || named[0].data_source_id !== source.id || (!stored.id && !matchingFilter(named[0].filter, properties, definition.kind))
        || (stored.id && named[0].id !== stored.id))) throw syncError("NOTION_VIEW_NAME_TAKEN");

    let column;
    if (mode === "tasks") column = await groupProjection(api, source, remote, ledger).catch(() => null);
    let id = pageId(named[0]?.id);
    if (!id) {
      if (stored.requestedAt) throw syncError("NOTION_VIEW_WAIT");
      if (stored.id) throw syncError("NOTION_VIEW_NAME_TAKEN");
      ledger.views[mode] = { requestedAt: Date.now() };
      await persist();
      const visible = definition.columns.map(name => name === managedGroup ? column?.id : properties[name]?.id).filter(Boolean);
      const configuration = { type: definition.type,
        properties: [...new Set([...Object.values(properties).map(prop => prop.id), ...visible].filter(Boolean))]
          .map(property_id => ({ property_id, visible: visible.includes(property_id) })),
        ...(mode === "tasks" ? { group_by: { type: "select", property_id: properties.Status.id, sort: { type: "manual" } } } : {}),
      };
      let created;
      try {
        created = await api.request("/views", { ...viewOptions, method: "POST", body: {
          database_id: databaseId, data_source_id: source.id, name: definition.name, type: definition.type, filter, configuration,
        } });
      } catch (error) {
        if (["NOTION_FORBIDDEN", "NOTION_UNAUTHORIZED", "NOTION_REQUEST_INVALID", "NOTION_NOT_FOUND", "NOTION_RATE_LIMITED"].includes(error.code)) {
          delete ledger.views[mode];
          await persist();
        }
        throw error;
      }
      id = pageId(created.id);
      if (!id) throw syncError("NOTION_VIEW_WAIT");
    }
    ledger.views[mode] = { id };
    await persist();
    await openExternal(url + "?v=" + id.replaceAll("-", ""));
    return { warning: mode === "tasks" && !column ? "NOTION_VIEW_GROUP_UNAVAILABLE" : "" };
  } catch (error) {
    await openDatabase();
    return { warning: ["NOTION_VIEW_NAME_TAKEN", "NOTION_VIEW_WAIT", "NOTION_FORBIDDEN", "NOTION_UNAUTHORIZED"].includes(error.code)
      ? error.code : "NOTION_VIEW_UNAVAILABLE" };
  }
}

module.exports = { openNotionView };
