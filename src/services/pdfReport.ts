import { sessionId } from '../domain/sessionLink';
import type { followUps, shareableMoments } from '../domain/practice';
import { reportHeading, atTime, midpoint, type Lesson } from '../domain/coaching';
import { MARKS, WAYS } from '../domain/read';
import { studies } from '../domain/conversation';
import { moveNames, speakerNames, type Conversation } from '../domain/conversationMoves';
import type { ReportRevision } from '../domain/schema';
import { readReport, type Reading } from '../domain/reading';
import {
  amber,
  blockHeight,
  body,
  createLayout,
  ink,
  rule,
  styles,
  violet,
  type Piece,
  type ReportAssets,
} from './pdfLayout';

export { loadReportAssets } from './pdfLayout';

// Render the selected revision only. Only explicitly supplied stills may be included. No pending transcript or private
// practice notes are consulted. The same builder also runs in headless tests.
export function buildReportPdf(report: ReportRevision, assets: ReportAssets = {}) {
  const reader = readReport(report);
  const { doc, width, page, place, list, para, font, finish } = createLayout(
    reader.title,
    report.revision_number,
    assets,
  );
  const { title, heading, sub, prose, small, label } = styles;
  const strong = { ...prose, bold: true, color: ink };
  const intro = (name: string) => [
    ...para(name, title, { after: 7, keepNext: true }),
    ...para(reader.title, strong, { after: 2, keepNext: true }),
    ...para('Session ' + sessionId(report) + '    /    ' + reader.subtitle, small),
  ];
  function separator(height = 16): Piece {
    return {
      height,
      betweenOnly: true,
      keepNext: true,
      paint(x, y) {
        doc
          .setDrawColor(rule)
          .setLineWidth(0.7)
          .line(x, y, x + width, y);
      },
    };
  }
  function callout(caption: string, content: string, warm = false): Piece[] {
    const lines = [
      ...para(
        caption,
        { ...label, color: warm ? amber : violet },
        { inset: 15, width: width - 30, after: 3, keepNext: true },
      ),
      ...para(content, { ...prose, color: ink }, { inset: 15, width: width - 30 }),
    ];
    return lines.map((line, i) => {
      const pad = i === 0 ? 11 : 0;
      const height = pad + line.height + (i === lines.length - 1 ? 11 : 0);
      return {
        ...line,
        height,
        paint(x, y) {
          doc.setFillColor(warm ? '#FFF5E8' : '#F3F0FF').rect(x, y, width, height + 0.1, 'F');
          doc.setFillColor(warm ? amber : violet).rect(x, y, 2.5, height + 0.1, 'F');
          line.paint(x, y + pad);
        },
      };
    });
  }
  const notices = reader.items.filter((i) => i.notice);
  const entries = reader.items.filter((i) => !i.notice);
  const multiple = reader.coaching.length > 1;
  const span = (range: Lesson['range']) => atTime(range.start_us) + ' – ' + atTime(range.end_us);
  const timeAndTrack = (lesson: Lesson) =>
    [span(lesson.range), lesson.subject].filter(Boolean).join('   /   ');
  function lessonParts(lesson: Lesson, prompt = 'Ask next'): Piece[] {
    const frame = report.scope === 'asset' && lesson.frameUs != null && assets.frames?.get(lesson.frameUs);
    const quote = lesson.passage && (lesson.who ? lesson.who + '   ' : '') + lesson.passage;
    const primary = [
      ...para(timeAndTrack(lesson), label, { after: 4, keepNext: true }),
      ...(lesson.title ? para(lesson.title, heading, { after: 7, keepNext: true }) : []),
    ];
    if (frame && frame.at >= lesson.range.start_us && frame.at < lesson.range.end_us) {
      const scale = Math.min(176 / frame.width, 112 / frame.height);
      const w = frame.width * scale,
        h = frame.height * scale;
      const lines = para(quote || lesson.what, quote ? sub : prose, { inset: w + 16, width: width - w - 16 });
      // Keep the image, timestamp and quotation together. Unbounded notes still flow normally.
      if (blockHeight(lines) <= 260) {
        primary.push({
          height: Math.max(h + 18, blockHeight(lines)) + 9,
          paint(x, y) {
            doc.addImage(frame.jpeg, 'JPEG', x, y, w, h);
            font(small).text('Frame at ' + atTime(frame.at), x, y + h + 13);
            for (const line of lines) {
              line.paint(x, y);
              y += line.height;
            }
          },
        });
      } else primary.push(...lines);
    } else primary.push(...para(quote || lesson.what, quote ? sub : prose, { after: 8 }));
    return [
      ...primary,
      ...(lesson.listen ? para(lesson.listen, prose, { after: 10 }) : []),
      ...(lesson.tryNext ? callout(prompt, lesson.tryNext) : []),
      ...(quote && lesson.what ? [separator(9), ...para(lesson.what, small)] : []),
    ];
  }
  function conversationParts(c: Conversation) {
    place(
      [
        ...para(c.headline, heading, { after: 5, keepNext: true }),
        ...para(c.advice, prose, { after: 9, keepNext: true }),
        ...para('You said ' + c.share.self + '% of the words. They said ' + c.share.other + '%.', strong),
      ],
      16,
    );
    for (const o of c.openings) {
      place(
        lessonParts(
          {
            skill: 'follow',
            title: moveNames[o.move],
            range: o.range,
            frameUs: midpoint(o.range),
            passage: o.lines.map((l) => speakerNames[l.who] + '   “' + l.text + '”').join('\n'),
            what: '',
            listen: o.why,
            tryNext: o.instead,
          },
          'Say this instead',
        ),
        22,
      );
    }
    if (c.worked)
      place(
        [
          ...para('What worked    /    ' + atTime(c.worked.range.start_us), sub, {
            after: 5,
            keepNext: true,
          }),
          ...para(c.worked.text, prose),
        ],
        24,
      );
    place(
      [
        ...para('Your habits', sub, { after: 6, keepNext: true }),
        ...c.habits.flatMap((h) => para(h.name + ': ' + h.value + '. ' + h.tip, prose, { after: 4 })),
      ],
      24,
    );
    if (c.next)
      place(
        [
          ...para('Open your next conversation like this', sub, { after: 5, keepNext: true }),
          ...para(c.next, { ...sub, bold: false }),
        ],
        20,
      );
  }
  const lead = reader.coaching.some((c) => reportHeading(c) === 'Coaching report');
  const reads = reader.coaching.flatMap((c) => (c.reads ?? []).map((person) => ({ person, file: c.filename })));
  // The read leads. Questions and measurements follow as support.
  if (reads.length) {
    page('Read');
    place(intro('The read'));
    for (const n of notices) place(callout(n.heading, n.text, true), 14);
    for (const { person, file } of reads) {
      const who = [multiple && file, reads.length > 1 && person.name].filter(Boolean).join('   /   ');
      place(
        [
          ...(who ? para(who, label, { after: 4, keepNext: true }) : []),
          ...para(person.summary, sub, { after: 8 }),
        ],
        18,
      );
      place([...para('In this video', heading, { after: 9, keepNext: true }), ...para(person.brief[0], prose, { after: 9 })], 6);
      for (const text of person.brief.slice(1)) place(para(text, prose, { after: 9 }));
      place(para(person.limits, small), 3);
      for (const [at, g] of person.groups.entries()) {
        const opens = person.groups[at - 1]?.way !== g.way;
        const kind = g.way === 'other' ? g.title : 'Most likely ' + g.title[0].toLowerCase() + g.title.slice(1);
        const header = [
          separator(22),
          ...(opens
            ? [...para(WAYS[g.way].title, heading, { after: 7, keepNext: true }), ...para(WAYS[g.way].meaning, prose, { after: 14, keepNext: true })]
            : []),
          ...para(kind + (g.moments.length > 1 ? '  ·  ' + g.moments.length + ' moments' : ''), sub, { after: 6, keepNext: true }),
          ...para(g.likely, prose, { after: 4, keepNext: true }),
          ...para('Could also be: ' + g.alternative[0].toLowerCase() + g.alternative.slice(1), small, { after: 9, keepNext: true }),
          ...callout('If we had asked', g.ask).map((piece) => ({ ...piece, keepNext: true })),
          { height: 14, keepNext: true, paint() {} },
        ];
        // The explanation travels with its first moment, so a heading is never left alone on a page.
        g.moments.forEach((m, index) => place([
          ...(index === 0 ? header : []),
          ...lessonParts(
            {
              skill: 'context',
              range: m.range,
              subject: m.confidence + ' confidence',
              frameUs: m.frameUs,
              title: '',
              passage: m.words,
              listen: '',
              tryNext: '',
              what:
                'Saw: ' + m.saw.join(', ') + '.' +
                (m.close ? '\nHere it could be: ' + m.alternative[0].toLowerCase() + m.alternative.slice(1) : '') +
                '\nBased on: ' + m.basis,
            },
            '',
          ),
        ], index === 0 ? 0 : 16));
      }
      const lines = person.statements.filter((l) => l.mark !== 'steady');
      if (lines.length) {
        place(
          [
            ...para('Line by line', heading, { after: 4, keepNext: true }),
            ...para(
              'The transcript lines that were not delivered at this person’s normal. Every other line was. The full transcript follows later.',
              small,
            ),
          ],
          24,
          60,
        );
        list(lines, 9, (l) => [
          ...para(atTime(l.range.start_us) + '   /   ' + MARKS[l.mark] + (l.title ? '   /   ' + l.title : ''), l.mark === 'steady' || l.mark === 'unseen' ? { ...label, color: '#59576E' } : label, { after: 2, keepNext: true }),
          ...para(l.text, prose),
        ]);
      }
    }
  }
  page(lead ? 'Coaching' : 'Findings');
  place(intro(reader.coaching.length === 1 && !lead ? reportHeading(reader.coaching[0]) : reads.length ? 'What to ask' : 'Session review'));
  if (!reads.length) for (const n of notices) place(callout(n.heading, n.text, true), 14);
  for (const [i, coach] of reader.coaching.entries()) {
    if (i > 0 && lead && (coach.lessons.length || coach.conversation)) page('Coaching');
    place(
      [
        ...(multiple ? para(coach.filename, sub, { after: 6, keepNext: true }) : []),
        ...para(coach.opening, prose),
      ],
      16,
    );
    list(coach.lessons, 23, (lesson) => lessonParts(lesson));
    if (coach.conversation) conversationParts(coach.conversation);
  }

  function totals(): Piece {
    return {
      height: 58,
      paint(x, y) {
        const step = width / reader.overview.length;
        reader.overview.forEach(({ label: caption, count }, i) => {
          font({ ...heading, color: violet }).text(String(count), x + i * step, y + 22);
          font({ ...small, bold: true }).text(caption, x + i * step, y + 41);
        });
        doc
          .setDrawColor(rule)
          .setLineWidth(0.7)
          .line(x, y + 56, x + width, y + 56);
      },
    };
  }
  function visibility(item: Reading): Piece[] {
    if (!item.coverage?.length) return [];
    return [
      {
        height: 23 * item.coverage.length + 5,
        keepNext: true,
        paint(x, y) {
          item.coverage!.forEach((row, index) => {
            const top = y + index * 23;
            font({ ...small, bold: true, color: body }).text(row.label, x, top + 15);
            const track = width - 155;
            doc.setFillColor('#EAE7F4').rect(x + 78, top + 8, track, 6, 'F');
            if (row.fraction > 0)
              doc.setFillColor(violet).rect(x + 78, top + 8, Math.min(1, row.fraction) * track, 6, 'F');
            font(small).text(row.duration, x + width, top + 15, { align: 'right' });
          });
        },
      },
      ...para(item.coverageCaption ?? '', small),
    ];
  }
  function activity(values: Reading['activity']): Piece[] {
    if (!values?.length) return [];
    return [
      {
        height: 40,
        keepNext: true,
        paint(x, y) {
          const step = width / values.length;
          values.forEach((v, i) => {
            doc.setFillColor(v === null ? '#E9E6F2' : v ? '#B95A19' : '#BDB9CF');
            const h = 3 + (v ?? 0) * 0.24;
            doc.rect(x + step * i, y + 31 - h, step * 0.78, h, 'F');
          });
        },
      },
      ...para(
        'Taller orange bars show more time marked as speech. Gray marks intervals with no speech detected or no measurement.',
        small,
        { after: 6 },
      ),
    ];
  }
  function finding(item: Reading): Piece[] {
    if (item.observation?.source_category === 'automated_measurement') {
      return [
        ...para([item.heading, item.subject, item.badge].filter(Boolean).join('    /    '), label, {
          after: 3,
          keepNext: true,
        }),
        ...para(item.text, { ...small, color: body }),
      ];
    }
    const meta = [item.subject, item.badge].filter(Boolean).join('    /    ');
    const result = [
      ...para(meta, label, { after: 4, keepNext: true }),
      ...para(
        item.heading,
        { ...sub, color: item.kind === 'warning' ? amber : ink },
        { after: 6, keepNext: true },
      ),
      ...para(item.text, prose, { after: 6 }),
    ];
    for (const value of item.findings ?? []) {
      const lines = para(value, { ...small, color: body }, { inset: 15, after: 4 });
      if (lines.length) {
        const draw = lines[0].paint;
        lines[0].paint = (x, y) => {
          doc.setFillColor(violet).circle(x + 4, y + 8, 1.7, 'F');
          draw(x, y);
        };
      }
      result.push(...lines);
    }
    result.push(...visibility(item), ...activity(item.activity));
    if (item.context) {
      const source = studies[item.context.study];
      result.push(
        ...para(item.context.meaning, prose, { after: 7 }),
        ...para(
          'Research    /    ' + source.name,
          { ...small, color: violet },
          { url: 'https://doi.org/' + source.doi },
        ),
      );
    }
    return result;
  }

  if (lead) page('Findings');
  if (entries.length || reader.overview.length) {
    place(
      [
        ...para(
          reader.coaching.some((c) => c.conversation) ? 'Measurements and movement' : 'All findings',
          lead ? title : heading,
          { after: 6, keepNext: true },
        ),
        ...(reader.overview.length ? [totals()] : []),
      ],
      22,
      140,
    );
    list(entries, 11, (item, index) => (index ? [separator(10), ...finding(item)] : finding(item)));
  }
  for (const coach of reader.coaching) {
    if (coach.transcript && coach.pauses.length > 0) {
      place(para('Pause timeline', heading), 22, 85);
      list(coach.pauses, 12, (gap) => [
        ...para(span(gap) + '    /    ' + ((gap.end_us - gap.start_us) / 1e6).toFixed(1) + ' s', label, {
          after: 4,
          keepNext: true,
        }),
        ...para(
          coach.pauseWords?.[gap.start_us] ??
            'The transcript does not separate the words before and after this gap.',
          prose,
        ),
      ]);
    } else if (coach.pauses.length > 0) {
      const times = coach.pauses;
      const row = (left: number): Piece => ({
        height: 23,
        paint(x, y) {
          for (let i = left; i < Math.min(left + 2, times.length); i++) {
            const t = times[i];
            const start = x + ((i - left) * (width + 26)) / 2;
            const end = start + (width - 26) / 2;
            font({ ...small, color: ink }).text(span(t), start, y + 14);
            font(label).text(((t.end_us - t.start_us) / 1e6).toFixed(1) + ' s', end, y + 14, {
              align: 'right',
            });
            doc
              .setDrawColor(rule)
              .setLineWidth(0.5)
              .line(start, y + 21, end, y + 21);
          }
        },
      });
      // Repeat the source and reading order when long timelines span pages.
      const perPage = Math.ceil(Math.ceil(times.length / 2) / Math.ceil(times.length / 48)) * 2;
      for (let i = 0; i < times.length; i += perPage) {
        const rows: Piece[] = [];
        for (let j = i; j < Math.min(times.length, i + perPage); j += 2) rows.push(row(j));
        place(
          [
            ...para('Pause timeline' + (i ? ' (continued)' : ''), heading, { after: 5, keepNext: true }),
            ...(multiple ? para(coach.filename, small, { after: 5, keepNext: true }) : []),
            ...para('Start and end times with gap length. Read across each row.', small, {
              after: 8,
              keepNext: true,
            }),
            ...rows,
          ],
          22,
        );
      }
    }
    if (coach.timingNote) place(para(coach.timingNote, small), 10);
    if (coach.transcript) {
      page('Transcript');
      place(
        [...para('Timed transcript', title, { after: 8 }), ...para(coach.transcriptLabel!, prose)],
        0,
        100,
      );
      // Put the time beside the first line. A long caption can still flow across pages.
      list(coach.transcript.cues, 10, (line) => {
        const pieces = para((line.who ? speakerNames[line.who] + ':  ' : '') + line.text, prose, {
          inset: 86,
        });
        const time = atTime(line.start);
        const first = pieces[0];
        if (!first) return [];
        return [
          {
            ...first,
            paint(x, y) {
              font(label).text(time, x, y + 13);
              first.paint(x, y);
            },
          },
          ...pieces.slice(1),
        ];
      });
    }
  }

  if (lead || reader.items.length > 1 || reader.coaching.length > 0) page('Sources');
  place(
    [
      ...para('How to read this review', lead ? title : heading, { after: 11, keepNext: true }),
      ...para(reader.guide, prose),
    ],
    24,
  );
  if (reader.coaching.length) {
    place(
      [
        ...para('What counts as evidence', sub, { after: 6, keepNext: true }),
        ...para(
          'Kinesis flags moments to check. A reviewer can confirm or correct them and add notes. A slash separates captions. Check the audio before quoting anyone.',
          prose,
        ),
      ],
      19,
    );
    place(
      [
        ...para('Check the original', sub, { after: 6, keepNext: true }),
        ...para(
          'Replay the passage in Kinesis. Listen through the next phrase. If voices overlap or a face is hard to see, record only what you can verify.',
          prose,
        ),
      ],
      19,
    );
  }
  place(
    [
      ...para('Research sources', heading, { after: 6, keepNext: true }),
      ...para(
        'These studies provide context for interpreting observations. Select a citation to open the paper.',
        small,
      ),
    ],
    23,
    72,
  );
  list(reader.references, 9, (ref) => {
    const url = 'https://doi.org/' + ref.doi;
    return [
      ...para(ref.topic, { ...small, bold: true, color: ink }, { url, keepNext: true }),
      ...para(ref.name + '    /    doi.org/' + ref.doi, { ...small, color: violet }, { url }),
    ];
  });
  return finish();
}

// Receive only the share preview's public fields. The private plan, transcript
// and unselected turns never enter this document.
export function buildPracticePdf(
  selected: ReturnType<typeof shareableMoments>,
  actions: ReturnType<typeof followUps>,
  assets: ReportAssets = {},
) {
  const name = selected.length ? 'Practice review' : 'Follow-ups';
  const { page, para, place, finish } = createLayout(name, null, assets);
  const { title, heading, prose, small, label } = styles;
  page('Shared details');
  place(para(name, title));
  for (const moment of selected) {
    place(
      [
        ...para(atTime(moment.at) + ' – ' + atTime(moment.end), label, { after: 5, keepNext: true }),
        ...para(moment.text, prose),
      ],
      22,
    );
  }

  for (const [index, row] of actions.entries()) {
    place(
      [
        ...(selected.length && !index ? para('Follow-ups', heading, { after: 16, keepNext: true }) : []),
        ...para('Action ' + (index + 1) + ' / ' + atTime(row.at), label, { after: 5, keepNext: true }),
        ...para(row.action, { ...prose, color: ink, bold: true }, { after: 6, keepNext: true }),
        ...para(row.owner ? 'Owner    /    ' + row.owner : 'No owner recorded', small, {
          after: 2,
          keepNext: true,
        }),
        ...para(row.due ? 'Due    /    ' + row.due : 'No due date recorded', small),
      ],
      20,
    );
  }
  return finish();
}
