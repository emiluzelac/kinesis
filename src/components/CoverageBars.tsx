/** Show positive measurement time. Missing data must remain distinct from a measured zero. */
export function CoverageBars({
  rows,
  caption,
}: {
  rows: { label: string; duration: string; fraction: number }[];
  caption?: string;
}) {
  return (
    <figure className="track-coverage">
      {rows.map((row) => (
        <div key={row.label}>
          <span>{row.label}</span>
          <div aria-hidden="true">
            <i style={{ width: row.fraction * 100 + '%' }} />
          </div>
          <b>{row.duration}</b>
        </div>
      ))}
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}
