import { renderToStaticMarkup } from 'react-dom/server';
import {
  AltArrowDownLinear, ArrowLeftLinear, ArrowRightLinear, ArrowRightUpLinear,
  CloseLinear, MagnifierZoomInLinear, MagnifierZoomOutLinear, MaximizeLinear,
} from '@emiluzelac/icona';
import { guides } from '../src/guides';
import { SiteCredit } from '../src/components/SiteCredit';

const origin = 'https://kinesis-alpha.vercel.app';
const cover = origin + '/kinesis-social.jpg';
const coverAlt = 'Kinesis tracks a speaker’s face and hand during an interview. See more in every frame.';

function DocsPage({ index }: { index: number }) {
  const current = guides[index];
  const previous = guides[index - 1];
  const next = guides[index + 1];
  const title = current.title + ' | Kinesis Docs';
  const url = origin + current.path;
  const guideNav = (
    <nav aria-label="Guides">
      {guides.map(({ label, path, icon: Icon }) => (
        <a key={path} href={path} aria-current={path === current.path ? 'page' : undefined}><Icon size={19} />{label}</a>
      ))}
    </nav>
  );
  const contents = (
    <nav aria-label="On this page">
      <h2>On this page</h2>
      {current.sections.map(s => <a key={s.id} href={'#' + s.id}>{s.heading}</a>)}
    </nav>
  );

  return (
    <html lang="en">
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>{title}</title>
        <meta name="description" content={current.intro} />
        <meta name="robots" content="max-image-preview:large" />
        <link rel="canonical" href={url} />
        <link rel="license" href="/licenses/source.txt" />
        <link rel="icon" type="image/svg+xml" href="/favicon.svg" />
        <link rel="stylesheet" href="/guides.css" />
        <script type="module" src="/guide-viewer.js" />
        <meta property="og:type" content="article" />
        <meta property="og:site_name" content="Kinesis" />
        <meta property="og:url" content={url} />
        <meta property="og:title" content={title} />
        <meta property="og:description" content={current.intro} />
        <meta property="og:image" content={cover} />
        <meta property="og:image:width" content="1200" />
        <meta property="og:image:height" content="630" />
        <meta property="og:image:alt" content={coverAlt} />
        <meta name="twitter:card" content="summary_large_image" />
        <meta name="twitter:title" content={title} />
        <meta name="twitter:description" content={current.intro} />
        <meta name="twitter:image" content={cover} />
        <meta name="twitter:image:alt" content={coverAlt} />
        <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({
          '@context': 'https://schema.org', '@type': 'TechArticle', headline: current.title,
          description: current.intro, url, inLanguage: 'en-US',
          image: current.sections.flatMap(({ figure }) => figure ? [origin + figure.src] : []),
          about: { '@id': origin + '/#software', '@type': 'SoftwareApplication', name: 'Kinesis' },
        }).replace(/</g, '\\u003c') }} />
      </head>
      <body id="top">
        <a className="skip" href="#guide">Skip to guide</a>
        <header>
          <div className="wrap top">
            <a className="brand" href="/"><img src="/kinesis-logo.svg" alt="Kinesis home" width="158" height="34" /></a>
            <a className="docs" href="/docs/">Docs</a>
            <a className="open" href="/workspace/" aria-label="Open workspace"><span>Open </span>workspace <ArrowRightUpLinear size={18} /></a>
          </div>
        </header>
        <div className="wrap layout">
          <aside className="side"><h2>Guides</h2>{guideNav}</aside>
          <details className="mobile"><summary>Browse guides <AltArrowDownLinear size={18} /></summary>{guideNav}{contents}</details>
          <main id="guide">
            <article>
              <h1>{current.title}</h1>
              <p className="intro">{current.intro}</p>
              {current.sections.map(({ id, heading, body, figure, after }, i) => (
                <section key={id} aria-labelledby={id}>
                  <h2 id={id}>{heading}</h2>
                  {body}
                  {figure && (
                    <figure>
                      <a className="screenshot" href={figure.src} target="_blank" rel="noopener"
                        data-title={figure.title} aria-label={'Enlarge screenshot of ' + figure.title}>
                        <img src={figure.src} width={figure.width} height={figure.height} alt={figure.alt}
                          loading={i === 0 ? 'eager' : 'lazy'} />
                        <span><MaximizeLinear size={16} />Enlarge</span>
                      </a>
                      <figcaption>{figure.caption}</figcaption>
                    </figure>
                  )}
                  {after}
                </section>
              ))}
            </article>
            <nav className="pager" aria-label="Other guides">
              {previous && <a href={previous.path} rel="prev"><ArrowLeftLinear size={17} />{previous.label}</a>}
              {next && <a href={next.path} rel="next">{next.label}<ArrowRightLinear size={17} /></a>}
            </nav>
          </main>
          <aside className="contents">{contents}</aside>
        </div>
        <footer className="wrap">
          <div>
            <SiteCredit />
            <p>Examples use generated portraits and sample recordings.</p>
          </div>
          <a href="#top">Back to top ↑</a>
        </footer>
        <dialog className="viewer" aria-labelledby="image-title">
          <div className="viewer-tools">
            <h2 id="image-title" />
            <button type="button" className="zoom">
              <span><MagnifierZoomInLinear size={20} />Zoom in</span>
              <span><MagnifierZoomOutLinear size={20} />Zoom out</span>
            </button>
            <button type="button" className="close" aria-label="Close image" autoFocus><CloseLinear size={22} /></button>
          </div>
          <div className="viewer-image" role="region" aria-label="Screenshot" />
        </dialog>
      </body>
    </html>
  );
}

// Only the authored guides have public URLs. The repository's docs/ tree stays private.
export const docsPages = new Map(guides.map(({ path }, index) => [
  path, '<!doctype html>\n' + renderToStaticMarkup(<DocsPage index={index} />),
]));
