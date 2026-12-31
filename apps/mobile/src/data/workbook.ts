/** Offline, dependency-free Office Open XML writer. Cells are values, never formulas.
 * A stored ZIP avoids external services, macros, scripts, or remote relationships. */
export type Cell = string | number;
export type ExportTable = { title: string; headers: readonly string[]; rows: readonly (readonly Cell[])[] };
const enc = (s: string) => new TextEncoder().encode(s);
const xml = (s: string) =>
  s
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff]/g, '')
    .replace(/_x([0-9a-fA-F]{4})_/g, '_x005F_x$1_')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
const csvCell = (c: Cell) => {
  const v = String(c);
  const str = typeof c === 'string' && /^[\s\uFEFF]*[=+@\-\t\r\n]/.test(v) ? "'" + v : v;
  return '"' + str.replace(/"/g, '""') + '"';
};
export function tableCsv(table: ExportTable) {
  return '\uFEFF' + [table.headers, ...table.rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
const crc32Table = Array.from({ length: 256 }, (_, i) => {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes: Uint8Array) {
  let n = 0xffffffff;
  for (const b of bytes) n = crc32Table[(n ^ b) & 255]! ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
}
const concat = (all: readonly Uint8Array[]) => {
  const data = new Uint8Array(all.reduce((size, a) => size + a.length, 0));
  let offset = 0;
  for (const a of all) {
    data.set(a, offset);
    offset += a.length;
  }
  return data;
};
const u16 = (...args: number[]) => new Uint8Array(args.flatMap((x) => [x & 255, (x >>> 8) & 255]));
const u32 = (...args: number[]) => u16(...args.flatMap((x) => [x & 65535, x >>> 16]));
function archive(files: Record<string, string>) {
  const locals: Uint8Array[] = [],
    central: Uint8Array[] = [];
  let at = 0;
  for (const [key, content] of Object.entries(files)) {
    const path = enc(key),
      bytes = enc(content);
    const meta = concat([u16(20, 0x800, 0, 0, 33), u32(crc32(bytes), bytes.length, bytes.length), u16(path.length, 0)]);
    const entry = concat([u32(0x04034b50), meta, path, bytes]);
    locals.push(entry);
    central.push(concat([u32(0x02014b50), u16(20), meta, u16(0, 0, 0), u32(0, at), path]));
    at += entry.length;
  }
  const directory = concat(central);
  return concat([
    ...locals,
    directory,
    u32(0x06054b50),
    u16(0, 0, central.length, central.length),
    u32(directory.length, at),
    u16(0),
  ]);
}
const column = (i: number) => {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
};
const preamble = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relation = 'http://schemas.openxmlformats.org/package/2006/relationships';
export function workbook({ headers, rows, title }: ExportTable) {
  if (
    !headers.length ||
    headers.length > 128 ||
    rows.length > 50000 ||
    rows.length * headers.length > 1000000 ||
    rows.some((r) => r.length !== headers.length || r.some((v) => String(v).length > 32767))
  )
    throw new Error('table dimensions');
  const name = xml((title.replace(/[\\/:?*\[\]']/g, ' ').trim() || 'NForce').slice(0, 31));
  const range = 'A1:' + column(headers.length - 1) + (rows.length + 1);
  const widths = headers.map((v, i) =>
    Math.min(64, Math.max(14, v.length + 5, ...rows.slice(0, 500).map((r) => String(r[i]).length + 3))),
  );
  const cols = widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('');
  const cells = [headers, ...rows]
    .map(
      (values, i) =>
        `<row r="${i + 1}"${!i ? ' ht="24" customHeight="1"' : ''}>` +
        values
          .map((v, j) => {
            const ref = column(j) + (i + 1);
            if (typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= Number.MAX_SAFE_INTEGER)
              return `<c r="${ref}" t="n"><v>${v}</v></c>`;
            return `<c r="${ref}" t="inlineStr" s="${i === 0 ? 1 : 0}"><is><t xml:space="preserve">${xml(String(v))}</t></is></c>`;
          })
          .join('') +
        '</row>',
    )
    .join('');
  return archive({
    '[Content_Types].xml':
      preamble +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels':
      preamble +
      `<Relationships xmlns="${relation}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':
      preamble +
      `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels':
      preamble +
      `<Relationships xmlns="${relation}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
    'xl/worksheets/sheet1.xml':
      preamble +
      `<worksheet xmlns="${main}"><dimension ref="${range}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${cols}</cols><sheetData>${cells}</sheetData><autoFilter ref="${range}"/></worksheet>`,
    'xl/styles.xml':
      preamble +
      `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF123449"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  });
}
