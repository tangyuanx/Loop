(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./knowledge-core.js"));
  else root.LoopTaskTemplates = factory(root.LoopKnowledgeCore);
})(globalThis, function (knowledge) {
  const briefFields = ["description", "hypothesis"];
  const text = value => typeof value === "string" ? value.trim() : "";

  function outline(nodes, includeNotes = false) {
    return (Array.isArray(nodes) ? nodes : []).filter(node => node && typeof node === "object")
      .slice().sort((a, b) => (Number(a.order) || 0) - (Number(b.order) || 0))
      .map(node => ({ title: text(node.title), ...(includeNotes && text(node.note) ? { note: node.note } : {}), children: outline(node.children, includeNotes) }))
      .filter(node => node.title || node.children.length);
  }

  function normalize(templates) {
    const ids = new Set();
    return (Array.isArray(templates) ? templates : []).flatMap(template => {
      const id = text(template?.id), title = text(template?.title);
      if (!id || !title || ids.has(id)) return [];
      ids.add(id);
      return [{
        id, title, groupId: text(template.groupId),
        brief: Object.fromEntries(briefFields.map(field => [field, knowledge.headings(text(template.brief?.[field]))
          .map(({ level, text }) => `${"#".repeat(level)} ${text}`).join("\n\n")])),
        ...(template.includeNotes === true ? { includeNotes: true } : {}),
        ...(Array.isArray(template.references) ? { references: [...new Set(template.references.filter(item => typeof item === "string" && item))] } : {}),
        nodes: outline(template.nodes, template.includeNotes === true),
      }];
    });
  }

  function capture(task, id, title, { includeNotes = false, references } = {}) {
    return normalize([{ id, title, groupId: task.groupId, brief: task, nodes: task.nodes, includeNotes, references }])[0];
  }

  function count(nodes) {
    return nodes.reduce((total, node) => total + 1 + count(node.children), 0);
  }

  function instantiate(nodes, taskId, createdAt, nextId, parentId = null, keepNotes = false) {
    return nodes.map((node, index) => {
      const id = nextId("node");
      return {
        id, taskId, parentId, order: index + 1, type: parentId ? "subtask" : "step",
        title: node.title, status: "todo", note: keepNotes ? node.note || "" : "", hypothesis: "", conclusion: "",
        createdAt, updatedAt: createdAt, statusChangedAt: createdAt, completedAt: "",
        collapsed: false, downstreamNodeIds: [],
        children: instantiate(node.children, taskId, createdAt, nextId, id, keepNotes),
      };
    });
  }

  return { normalize, capture, count, instantiate };
});
