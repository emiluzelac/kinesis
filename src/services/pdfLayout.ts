import type { ReportFrames } from './reportFrames';
import { jsPDF } from 'jspdf';

export interface ReportAssets {
  frames?: ReportFrames;
  logo?: HTMLCanvasElement;
  fonts?: [ArrayBuffer, ArrayBuffer];
}

async function loadLogo() {
  const logo = new Image();
  logo.src = '/kinesis-logo.svg';
  await logo.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 800;
  canvas.height = Math.round((canvas.width * logo.naturalHeight) / logo.naturalWidth);
  const ctx = canvas.getContext('2d');
  if (ctx) {
    ctx.drawImage(logo, 0, 0, canvas.width, canvas.height);
    return canvas;
  }
}

async function loadFont(weight: string) {
  const response = await fetch('/assets/dm-sans-' + weight + '.ttf');
  if (!response.ok) throw new Error('Font unavailable');
  const buffer = await response.arrayBuffer();
  if (new DataView(buffer).getUint32(0) !== 0x10000) throw new Error('Invalid font');
  return buffer;
}

export async function loadReportAssets(): Promise<ReportAssets> {
  // Keep the export usable if a locally hosted display asset is missing.
  const [logo, fonts] = await Promise.all([
    loadLogo().catch(() => undefined),
    Promise.all([loadFont('regular'), loadFont('bold')]).catch(() => undefined),
  ]);
  return { logo, fonts };
}

export const ink = '#181626',
  body = '#363449',
  muted = '#59576E',
  violet = '#5836BD',
  rule = '#DDDCE7',
  amber = '#99460D';
const margin = 50,
  top = 81;
export type Section = 'Read' | 'Coaching' | 'Transcript' | 'Findings' | 'Practice' | 'Sources' | 'Shared details';
type TypeStyle = { size: number; leading: number; bold?: boolean; color?: string };
// Each size is three quarters of its on-screen twin in src/type.css; leading follows the same three ratios.
export const styles = {
  title: { size: 30, leading: 36, bold: true, color: ink },
  heading: { size: 18, leading: 21.6, bold: true, color: ink },
  sub: { size: 13.5, leading: 18.2, bold: true, color: ink },
  prose: { size: 12, leading: 18, color: body },
  small: { size: 10.5, leading: 15.75, color: muted },
  label: { size: 10.5, leading: 15.75, bold: true, color: violet },
} satisfies Record<string, TypeStyle>;

// A piece is one measured line or an indivisible graphic. Heights include leading.
export type Piece = {
  height: number;
  paint: (x: number, top: number) => void;
  keepNext?: boolean;
  betweenOnly?: boolean;
};
type TextOptions = {
  inset?: number;
  width?: number;
  after?: number;
  keepNext?: boolean;
  url?: string;
};
export const blockHeight = (parts: Piece[]) => parts.reduce((h, p) => h + p.height, 0);

function registerFont(doc: jsPDF, data: ArrayBuffer, style: string) {
  const file = 'DMSans-' + style + '.ttf';
  const bytes = new Uint8Array(data);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  doc.addFileToVFS(file, btoa(binary));
  doc.addFont(file, 'DM Sans', style);
}

export function createLayout(title: string, revision: number | null, assets: ReportAssets) {
  const doc = new jsPDF({
    unit: 'pt',
    format: 'a4',
    compress: true,
    putOnlyUsedFonts: true,
    floatPrecision: 4,
  });
  doc.setProperties({ title, subject: revision === null ? title : 'Session review', creator: 'Kinesis' });
  doc.setLanguage('en-US');
  if (assets.fonts) {
    registerFont(doc, assets.fonts[0], 'normal');
    registerFont(doc, assets.fonts[1], 'bold');
  }
  const font = (s: TypeStyle) =>
    doc
      .setFont(assets.fonts ? 'DM Sans' : 'helvetica', s.bold ? 'bold' : 'normal')
      .setFontSize(s.size)
      .setTextColor(s.color ?? body);
  const width = doc.internal.pageSize.getWidth() - 2 * margin;
  const bottom = doc.internal.pageSize.getHeight() - 65;
  const capacity = bottom - top;
  const sections: Section[] = [];
  let y = top;

  function page(section: Section) {
    if (sections.length) doc.addPage();
    sections.push(section);
    y = top;
  }
  // Keep the last pair together if the final block would occupy less than
  // a third of a page by itself and both fit comfortably on a fresh page.
  function list<T>(items: T[], gap: number, render: (item: T, index: number) => Piece[]) {
    // Hold at most two entries, including their optional script fallback canvases.
    let pending: Piece[] | undefined;
    for (const [index, item] of items.entries()) {
      const parts = pending ?? render(item, index);
      pending = index === items.length - 2 ? render(items[index + 1], index + 1) : undefined;
      const last = pending ? blockHeight(pending) : 0;
      const pair = blockHeight(parts) + last + gap;
      const balance =
        last > 0 &&
        last < capacity / 3 &&
        pair < capacity &&
        y + gap + pair > bottom &&
        y > top + capacity / 3;
      place(parts, gap, balance ? gap + last : 0);
    }
  }
  function place(parts: Piece[], gap = 0, keepWith = 0) {
    if (!parts.length) return;
    const next = () => page(sections[sections.length - 1]);
    // Prefer a single complete block. Split only oversized blocks, respecting
    // headings, paired lines and widows even when a reviewer writes several pages.
    const total = blockHeight(parts);
    const spacing = y > top ? gap : 0;
    const minimum = total <= capacity ? total : 135;
    if (y > top && y + spacing + minimum + keepWith > bottom) next();
    else y += spacing;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      let required = p.height;
      for (let j = i; parts[j].keepNext && j + 1 < parts.length; j++) {
        required += parts[j + 1].height;
        if (required > capacity) break;
      }
      if (y > top && y + required > bottom) next();
      if (y === top && p.betweenOnly) continue;
      p.paint(margin, y);
      y += p.height;
    }
  }
  // Use browser shaping only for text outside the bundled Latin subset.
  // This preserves scripts such as Arabic, CJK, and emoji in imported notes.
  const native = (s: string) => typeof document !== 'undefined' && /[^\x20-\xff\n“”‘’–—…•€Œœ]/u.test(s);
  function makeCanvas(s: TypeStyle, width: number) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * 3);
    canvas.height = Math.ceil(s.leading * 3);
    const ctx = canvas.getContext('2d')!;
    ctx.font = (s.bold ? '700 ' : '400 ') + s.size * 3 + 'px system-ui';
    ctx.fillStyle = s.color ?? body;
    return ctx;
  }
  function para(value: string, s: TypeStyle = styles.prose, opts: TextOptions = {}): Piece[] {
    const indent = opts.inset ?? 0;
    const w = opts.width ?? width - indent;
    const safe = value
      .normalize('NFC')
      .replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ')
      .trim();
    if (!safe) return [];
    font(s);
    const canvas = native(safe) ? makeCanvas(s, w) : null;
    const measure = (line: string) =>
      canvas && native(line) ? canvas.measureText(line).width / 3 : doc.getTextWidth(line);
    const lines: string[] = [];
    for (const paragraph of safe.split('\n')) {
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const test = line ? line + ' ' + word : word;
        if (measure(test) <= w) {
          line = test;
          continue;
        }
        if (line) lines.push(line);
        line = word;
        if (measure(word) <= w) continue;
        // Break long identifiers without dropping characters or splitting emoji.
        line = '';
        for (const { segment } of new Intl.Segmenter('en', { granularity: 'grapheme' }).segment(word)) {
          if (line && measure(line + segment) > w) {
            lines.push(line);
            line = '';
          }
          line += segment;
        }
      }
      lines.push(line);
    }
    return lines.map((line, i) => ({
      height: s.leading + (i === lines.length - 1 ? (opts.after ?? 0) : 0),
      keepNext:
        i === lines.length - 1
          ? opts.keepNext
          : i === 0 || i === lines.length - 2 || (opts.keepNext && lines.length < 5),
      paint(x, top) {
        if (!line) return;
        const baseline = (s.leading - s.size) / 2 + s.size * 0.79;
        if (canvas && native(line)) {
          canvas.clearRect(0, 0, canvas.canvas.width, canvas.canvas.height);
          canvas.fillText(line, 0, baseline * 3, w * 3);
          doc.addImage(canvas.canvas, 'PNG', x + indent, top, w, s.leading);
        } else {
          font(s).text(line, x + indent, top + baseline);
          if (opts.url) doc.link(x + indent, top, doc.getTextWidth(line), s.leading, { url: opts.url });
        }
      },
    }));
  }

  function finish() {
    const nav = [...new Set(sections)];
    const label = { ...styles.small, bold: true };
    const end = margin + width;
    for (const [i, current] of sections.entries()) {
      doc.setPage(i + 1);
      if (assets.logo) {
        const h = (99 * assets.logo.height) / assets.logo.width;
        doc.addImage(assets.logo, 'PNG', margin, 37 - h / 2, 99, h, 'brand');
      } else font(styles.heading).text('Kinesis', margin, 43);
      doc.setDrawColor(rule).setLineWidth(0.7).line(margin, 60, end, 60);
      let x = end;
      for (const section of [...nav].reverse()) {
        font({ ...label, color: section === current ? violet : muted });
        const w = doc.getTextWidth(section);
        x -= w;
        doc.text(section, x, 41);
        doc.link(x - 5, 25, w + 10, 30, { pageNumber: sections.indexOf(section) + 1 });
        if (section === current)
          doc
            .setDrawColor(violet)
            .setLineWidth(2)
            .line(x, 60, x + w, 60);
        x -= 22;
      }
      doc
        .setDrawColor(rule)
        .setLineWidth(0.7)
        .line(margin, bottom + 13, end, bottom + 13);
      const foot = bottom + 36;
      font({ ...styles.small, size: 9.5 }).text(
        revision === null
          ? 'Selected items only   /   Original media omitted'
          : 'Research use   /   Revision ' + revision + (assets.frames?.size ? '   /   Includes video stills' : '   /   Original media omitted'),
        margin,
        foot,
      );
      font(label).text(i + 1 + '   /   ' + sections.length, end, foot, { align: 'right' });
    }
    return doc.output('blob');
  }
  return { doc, width, page, place, list, para, font, finish, remaining: () => bottom - y };
}
