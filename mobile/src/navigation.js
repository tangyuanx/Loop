const paths = {
  today: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5"/>',
  tasks: '<path d="M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM3 13h6l1 3h4l1-3h6"/>',
  create: '<path d="M4 12h16M12 4v16"/>',
  notes: '<path d="M5 20V5q0-2 2-2h12v18H7a2 2 0 0 1 0-4h12M9 8h6M9 11h3"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4m8-4v4"/>',
  cloud: '<path d="M7 19a5 5 0 0 1-1-10 7 7 0 0 1 13 2 4 4 0 0 1-1 8z"/>',
  search: '<circle cx="10" cy="10" r="6"/><path d="M15 15l5 5"/>',
  bolt: '<path d="M14 2L5 14h6l-1 8 9-12h-6z"/>'
};
export const icon = key => '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths[key] + '</svg>';
export function mountNavigation() {
  document.querySelector("nav").innerHTML = Object.entries({today:"今日",tasks:"任务",create:"记一下",notes:"笔记",calendar:"日历"})
    .map(([key,label]) => key === "create" ? '<button class="add" aria-label="记一下" data-action="create">' + icon(key) + '</button>' :
      '<button data-tab="' + key + '">' + icon(key) + label + '</button>').join("");
}
export function dateKey(date) {
  return [date.getFullYear(),String(date.getMonth()+1).padStart(2,"0"),String(date.getDate()).padStart(2,"0")].join("-");
}
export const asDay = value => new Date(value + "T12:00:00");
export function week(day, scheduled) {
  const cursor = asDay(day);
  cursor.setDate(cursor.getDate() - (cursor.getDay() + 6) % 7);
  return '<div class="week">' + [..."一二三四五六日"].map(label => {
    const key = dateKey(cursor);
    const date = cursor.getDate();
    cursor.setDate(date + 1);
    return '<button data-action="day" data-key="' + key + '" aria-label="' + key + '" aria-current="' + (key === day) +
      '" class="' + (scheduled.has(key) ? "planned" : "") + '"><small>' + label + '</small><span>' + date + '</span></button>';
  }).join("") + "</div>";
}
