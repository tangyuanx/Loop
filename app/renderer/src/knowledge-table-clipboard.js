import { htmlTableLayout } from './knowledge-tiptap-markdown.js';

const cellLimit = 50000;
const columnLimit = 1000;

function tableAttributes(element) {
  return Object.fromEntries(['style', 'width', 'span', 'colwidth', 'data-colwidth']
    .map(name => [name, element.getAttribute(name)]));
}

export function normalizeClipboardTables(html) {
  if (!/<table[\s>]/i.test(html)) return html;
  // Keep the input inert and let the editor's schema parse the normalized HTML.
  const template = document.createElement('template');
  template.innerHTML = html;
  const doc = template.content.ownerDocument;
  for (const table of [...template.content.querySelectorAll('table')].reverse()) {
    if (table.parentElement?.closest('table')) {
      const paragraphs = Array.from(table.rows, row => {
        const block = doc.createElement('p');
        block.textContent = Array.from(row.cells, cell => cell.textContent.trim()).join('\t');
        return block;
      });
      if (table.caption?.textContent.trim()) {
        const caption = doc.createElement('p');
        caption.append(...table.caption.childNodes);
        paragraphs.unshift(caption);
      }
      table.replaceWith(...paragraphs);
      continue;
    }
    if (table.caption) {
      const caption = doc.createElement('p');
      caption.append(...table.caption.childNodes);
      if (caption.textContent.trim() || caption.querySelector('img')) table.before(caption);
      table.caption.remove();
    }
    const layout = htmlTableLayout();
    for (const group of table.querySelectorAll(':scope > colgroup')) {
      layout.beginColumns(tableAttributes(group));
      for (const col of group.querySelectorAll(':scope > col')) layout.addColumn(tableAttributes(col));
      layout.endColumns();
    }
    let section;
    for (const row of table.rows) {
      if (row.parentElement !== section) {
        section = row.parentElement;
        layout.nextGroup();
      }
      layout.nextRow();
      const rowsLeft = section.rows.length - row.sectionRowIndex;
      for (const cell of row.cells) {
        const rowspan = Math.min(cell.rowSpan || rowsLeft, rowsLeft);
        const { width } = layout.cell(tableAttributes(cell), { rowspan, colspan: cell.colSpan });
        if (rowspan !== cell.rowSpan) cell.rowSpan = rowspan;
        cell.removeAttribute('data-colwidth');
        if (width) cell.setAttribute('colwidth', width);
        else cell.removeAttribute('colwidth');
      }
    }
  }
  return template.innerHTML;
}

function delimitedGrid(text,delimiter) {
  const rows=[[]];
  let row=rows[0],field='',quoted=false,closed=false;
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch!=='"')field+=ch;
      else if(text[i+1]==='"'){field+='"';i++;}
      else{quoted=false;closed=true;}
    }else if(ch===delimiter||ch==='\n'){
      row.push(field);
      field='';closed=false;
      if(ch==='\n'){row=[];rows.push(row);}
      if(rows.length>cellLimit||row.length>=columnLimit)return null;
    }else if(closed)return null;
    else if(ch==='"'&&!field)quoted=true;
    else field+=ch;
  }
  if(quoted)return null;
  row.push(field);
  let width=0;
  for(const line of rows)width=Math.max(width,line.length);
  return width*rows.length<=cellLimit?rows:null;
}

function textGrid(data) {
  const csv = data?.getData('text/csv');
  const plain = data?.getData('text/plain') || '';
  const input = (csv || plain).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n$/, '');
  if (!input || input.length > 2_000_000) return null;
  if (!csv && (input.includes('\t') || /(?:^|\n)"/.test(input))) {
    const grid = delimitedGrid(input, '\t');
    if (grid?.some(row => row.length > 1 || /[\t\n"]/.test(row[0]))) return grid;
  }
  if (!input.includes(',') || !csv && !input.includes('\n')) return null;
  const grid = delimitedGrid(input, ',');
  // Plain text requires a consistent rectangle. The CSV flavor is explicit.
  return grid?.[0].length > 1 && (csv || grid.every(row => row.length === grid[0].length)) ? grid : null;
}

export function clipboardTable(data) {
  const grid = textGrid(data);
  const html = data?.getData('text/html')?.trim();
  if (!grid || !html) return grid;
  // Some clipboard sources send HTML metadata alongside their actual text payload.
  const template = document.createElement('template');
  template.innerHTML = html;
  for (const element of template.content.querySelectorAll('script,style,meta,link,title,template')) element.remove();
  return template.content.textContent.trim() || template.content.querySelector('table,img,hr') ? null : grid;
}

export function serializeTableGrid(rows) {
  return rows.map(row => row.map(value => /[\t\r\n"]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value)
    .join('\t')).join('\n');
}
