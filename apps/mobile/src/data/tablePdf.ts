import { renderFontPdf } from './payslipUnicodePdf';
import type { Cell, ExportTable } from './workbook';

const plain = (v: Cell) =>
  String(v)
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ')
    .trim();
function wrap(s: string, cap: number) {
  const lines: string[] = [];
  let chars = Array.from(s);
  while (chars.length > cap) {
    const space = chars.slice(0, cap + 1).lastIndexOf(' ');
    const cut = space > Math.floor(cap / 2) ? space : cap;
    lines.push(chars.slice(0, cut).join(''));
    chars = chars.slice(cut + (chars[cut] === ' ' ? 1 : 0));
  }
  lines.push(chars.join(''));
  return lines;
}
/** Preserve all selected columns. Wide grids repeat the first column on continuation sheets. */
export function tablePdf(table: ExportTable, demo: boolean) {
  const { headers, rows } = table;
  if (
    !headers.length ||
    headers.length > 128 ||
    rows.length > 10000 ||
    rows.some((r) => r.length !== headers.length || r.some((v) => String(v).length > 4000))
  )
    throw new Error('table dimensions');
  return renderFontPdf((encode) => {
    const pages: string[] = [];
    const label = (text: string, x: number, y: number, pt: number, color = '0.08 0.16 0.21') =>
      color + ' rg BT /F1 ' + pt + ' Tf ' + x.toFixed(1) + ' ' + y + ' Td ' + encode(text) + ' Tj ET\n';
    const bands = Math.ceil(Math.max(1, headers.length - 1) / 7);
    for (let band = 0; band < bands; band++) {
      const indices = [0, ...headers.slice(1 + band * 7, 8 + band * 7).map((_, i) => 1 + band * 7 + i)];
      const widest = indices.map((idx) =>
        Math.min(48, Math.max(11, headers[idx]!.length, ...rows.slice(0, 250).map((r) => plain(r[idx]!).length))),
      );
      const total = widest.reduce((sum, x) => sum + x, 0);
      const widths = widest.map((w) => 42 + ((782 - 42 * indices.length) * w) / total);
      const x = indices.map((_, j) => 36 + widths.slice(0, j).reduce((a, b) => a + b, 0));
      const lines = (r: readonly Cell[]) => indices.map((k, j) => wrap(plain(r[k]!), Math.floor((widths[j]! - 12) / 4.9)));
      const head = lines(headers);
      const headHeight = 10 + Math.max(...head.map((c) => c.length)) * 10;
      if (headHeight > 210) throw new Error('column title too long');
      let page = '',
        y = 0;
      function newPage() {
        if (page) pages.push(page);
        page = label(
          'NFORCE   /   ' + (demo ? 'SAMPLE DATA' : 'CONFIDENTIAL') + (bands > 1 ? '   /   ' + (band + 1) + ' of ' + bands : ''),
          30,
          559,
          8,
          '0.04 0.38 0.37',
        );
        page += label(plain(table.title).slice(0, 76), 30, 534, 15);
        page += '0.06 0.18 0.25 rg 30 ' + (515 - headHeight) + ' 782 ' + headHeight + ' re f\n';
        head.forEach((col, j) =>
          col.forEach((t, i) => {
            page += label(t, x[j]!, 501 - i * 10, 8, '1 1 1');
          }),
        );
        y = 515 - headHeight;
      }
      newPage();
      rows.forEach((r, index) => {
        const cells = lines(r);
        const height = Math.max(...cells.map((c) => c.length));
        if (y - height * 10 - 10 < 44) newPage();
        let start = 0;
        while (start < height) {
          const count = Math.min(height - start, Math.floor((y - 54) / 10));
          if (count < 1) {
            newPage();
            continue;
          }
          const h = count * 10 + 10;
          if (index % 2 === 1) page += '0.95 0.97 0.98 rg 30 ' + (y - h) + ' 782 ' + h + ' re f\n';
          cells.forEach((col, j) =>
            col.slice(start, start + count).forEach((t, i) => {
              page += label(t, x[j]!, y - 13 - i * 10, 8);
            }),
          );
          y -= h;
          start += count;
        }
      });
      pages.push(page);
    }
    return pages.map(
      (page, i) =>
        page +
        label('NForce   /   ' + rows.length + ' rows', 30, 24, 8) +
        label('Page ' + (i + 1) + ' of ' + pages.length, 701, 24, 8),
    );
  }, true);
}
