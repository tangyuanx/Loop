// Work on the same ordered children arrays as the desktop. Moving a subtree
// never recreates its children or breaks references to a marked next action.
export function locate(nodes, key, parent = null) {
  for (const [index,node] of nodes.entries()) {
    if (node.id === key) return { items:nodes, node, index, parent };
    const child = locate(node.children || [], key, node);
    if (child) return child;
  }
  return null;
}
function reorder(items) { items.forEach((node,index) => { node.order = index + 1; }); }
export function moveBranch(task, key, direction) {
  const found = locate(task.nodes, key);
  if (!found) throw new Error("Missing node");
  const { items, node, index, parent } = found;
  let destination = items, before = index, owner = parent;
  if (direction === "up" && index) before--;
  else if (direction === "down" && index < items.length-1) before++;
  else if (direction === "indent" && index) {
    owner = items[index-1];
    destination = owner.children ||= [];
    before = destination.length;
  } else if (direction === "outdent" && parent) {
    const above = locate(task.nodes, parent.id);
    destination = above.items;
    owner = above.parent;
    before = above.index + 1;
  } else return false;
  items.splice(index, 1);
  destination.splice(before, 0, node);
  node.parentId = owner?.id || null;
  node.type = owner ? "subtask" : "step";
  node.updatedAt = task.updatedAt;
  reorder(items);
  if (destination !== items) reorder(destination);
  return true;
}
