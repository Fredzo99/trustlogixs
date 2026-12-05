// Builds every inner page from the header, footer and sections in index.html plus content/*.json.
// Run after changing any of those:  npm run pages
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('..', import.meta.url)));
const read = (f) => readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const write = (f, text) => { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, text); };
const blog = JSON.parse(read('content/blog.json'));
const legal = JSON.parse(read('content/legal.json'));

function must(text, re, what) {
  const m = text.match(re);
  if (!m) throw new Error(`index.html: could not find ${what}`);
  return m[0];
}

/* ---------- 1. Point the home page links at the real pages ---------- */
const POST_IMAGES = ['blog-1', 'blog-2', 'blog-3', 'truck-driver', 'warehouse-team', 'airport-cargo', 'harbor-loading', 'air-freight', 'facility-staff-2'];
const image = (i) => `/assets/img/${POST_IMAGES[i % POST_IMAGES.length]}.webp`;
const longDate = (d) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });

let home = read('index.html')
  .replace(/href="https:\/\/trustlogixglobal\.com\/terms-and-conditions\/"/g, 'href="/terms"')
  .replace(/href="https:\/\/trustlogixglobal\.com\/privacy-policy-2\/"/g, 'href="/privacy"')
  .replace(/href="https:\/\/trustlogixglobal\.com\/sales-and-refund\/"/g, 'href="/refunds"')
  .replace(/href="https:\/\/trustlogixglobal\.com\/([a-z0-9-]+)\/"/g, 'href="/blog/$1"')
  .replace(/href="\/#(services|about|blog|faq|contact)"/g, 'href="/$1"');
writeFileSync('index.html', home);

/* ---------- 2. Shared pieces ---------- */
const rooted = (html) => html.replace(/(src|href)="assets\//g, '$1="/assets/');
const sprite = must(home, /<svg width="0" height="0"[\s\S]*?<\/svg>(?=\s*\n\s*(<a class="skip-link"|<main))|<svg width="0" height="0"[\s\S]*?<\/defs>\s*<\/svg>/, 'the icon sprite');
const top = rooted(must(home, /<div class="topbar">[\s\S]*?<\/header>/, 'the header'))
  .replace(/ is-active/g, '').replace(/ aria-current="page"/g, '');
const footer = rooted(must(home, /<footer id="contact" class="footer">[\s\S]*<\/footer>\s*(?=\n\s*<button class="to-top)/, 'the footer'));
const toTop = must(home, /<button class="to-top[\s\S]*?<\/button>/, 'the back-to-top button');
const icon = must(home, /<link rel="icon"[^\n]*>/, 'the favicon');
const styles = must(home, /css\/styles\.css\?v=\d+/, 'the stylesheet link');
const script = must(home, /js\/main\.js\?v=\d+/, 'the script link');

// A home page section, found by the class on its opening tag.
const section = (cls) => rooted(must(home, new RegExp(`<section[^>]*class="(?:section )?${cls}(?: [^"]*)?"[\\s\\S]*?\\n</section>`), `the ${cls} section`));

const navFor = (current) => current ? top.replace(new RegExp(`<a class="nav__link" href="${current}">`), `<a class="nav__link is-active" href="${current}" aria-current="page">`) : top;

const banner = ({ current, title, lead, crumbs = [], extra = '' }) => `<div class="pagehead">
  ${navFor(current)}
  <div class="container pagehead__body">
    <ol class="crumbs" aria-label="Breadcrumb"><li><a href="/">Home</a></li>${crumbs.map(([text, href]) => `<li><a href="${href}">${text}</a></li>`).join('')}<li aria-current="page">${title}</li></ol>
    <h1>${title}</h1>
    ${lead ? `<p>${lead}</p>` : ''}${extra}
  </div>
</div>`;

const head = ({ title, description, extraHead = '', robots = '' }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title} | TrustLogix Global</title>
  <meta name="description" content="${description.replace(/"/g, '&quot;')}">${robots}
  <meta name="theme-color" content="#1D1A1B">
  <link rel="preload" href="/assets/fonts/archivo.woff2" as="font" type="font/woff2" crossorigin>
  <link rel="stylesheet" href="/${styles}">
  <link rel="stylesheet" href="/css/pages.css?v=1">
  ${icon}${extraHead}
</head>`;

const shell = ({ body, ...meta }) => `${head({ ...meta, extraHead: `\n  <script>document.documentElement.classList.add('js');</script>` })}
<body>
${sprite}
<a class="skip-link" href="#main">Skip to content</a>
${banner(meta)}
<main id="main">
${body}
</main>
${footer}
${toTop}
<script src="/${script}" defer></script>
</body>
</html>
`;

const page = (file, options) => write(`pages/${file}.html`, shell(options));

/* ---------- 3. Pages made from home page sections ---------- */
const cta = section('cta');

page('services', {
  current: '/services', title: 'Our services',
  description: 'Air, sea, rail and land freight plus secure warehousing for pets, livestock and commercial goods.',
  lead: 'Air, sea, rail and land freight, with secure warehousing in between.',
  body: [section('services').replace(/<a class="btn btn--dark"[\s\S]*?<\/a>/, ''), section('process'), section('why'), cta].join('\n\n'),
});

page('about', {
  current: '/about', title: 'About TrustLogix',
  description: 'Who TrustLogix Global is and how we move pets, livestock and commercial cargo.',
  lead: 'Careful handling, real-time visibility and people who treat every shipment like their own.',
  body: [section('about2').replace(/<div class="about2__cta">\s*<a class="btn btn--red" href="\/about">About more/, '<div class="about2__cta">\n          <a class="btn btn--red" href="/services">Our services'), section('stats'), section('testimonials'), cta].join('\n\n'),
});

page('faq', {
  current: '/faq', title: 'Frequently asked questions',
  description: 'Answers about freight services, pet and livestock transport, tracking and booking.',
  lead: 'How we ship, what we carry and how to get started.',
  body: [section('faq'), cta].join('\n\n'),
});

const contactCard = (iconId, label, value, href) => `<${href ? `a href="${href}"` : 'div'} class="contactcard">
        <span class="feature__ic"><svg class="ic"><use href="#i-${iconId}"/></svg></span>
        <small>${label}</small><strong>${value}</strong>
      </${href ? 'a' : 'div'}>`;

page('contact', {
  current: '/contact', title: 'Contact us',
  description: 'Call or email TrustLogix Global for a shipping plan and quote.',
  lead: 'Tell us what you are shipping and where. We will come back to you with a plan and a quote.',
  body: `<section class="section">
  <div class="container">
    <div class="contactgrid">
      ${contactCard('phone', 'Call us', '+1 256-792-3163', 'tel:+12567923163')}
      ${contactCard('mail', 'Email us', 'mail@trustlogixs.com', 'mailto:mail@trustlogixs.com')}
      ${contactCard('clock', 'Opening hours', 'Mon &ndash; Sat, 8:00 AM &ndash; 6:00 PM')}
      ${contactCard('pin', 'Location', 'Alabama, United States')}
    </div>
    <div class="note">
      <h2>What to include in your message</h2>
      <ul>
        <li>What you are shipping: pet, livestock, household goods or commercial cargo, with size and weight.</li>
        <li>Where from, where to, and the date you need it there.</li>
        <li>Any special care, temperature or paperwork requirements.</li>
      </ul>
      <p>Already shipping with us? <a href="/track">Track your shipment</a> or <a href="/account">sign in to your account</a>.</p>
    </div>
  </div>
</section>`,
});

/* ---------- 4. Blog ---------- */
const sentenceFrom = (html, max = 150) => {
  const text = html.replace(/<h\d>[\s\S]*?<\/h\d>/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, text.lastIndexOf(' ', max))}&hellip;`;
};
const card = (post, i) => `<article class="post">
        <a class="post__img" href="/blog/${post.slug}" tabindex="-1" aria-hidden="true"><img src="${image(i)}" width="899" height="674" alt="" loading="lazy"></a>
        <div class="post__body">
          <p class="post__meta"><svg class="ic"><use href="#i-cal"/></svg><time datetime="${post.date}">${longDate(post.date)}</time></p>
          <h3><a href="/blog/${post.slug}">${post.title}</a></h3>
          <p class="post__excerpt">${sentenceFrom(post.html, 120)}</p>
        </div>
      </article>`;

page('blog', {
  current: '/blog', title: 'Blog &amp; news',
  description: 'Guides on safe pet travel by road, rail, sea and air.',
  lead: 'Tips and guides for safer travel.',
  body: `<section class="section">
  <div class="container">
    <div class="posts">
      ${blog.map(card).join('\n      ')}
    </div>
  </div>
</section>
${cta}`,
});

// Old editor markup: one heading level per step, no repeated page title, tidy apostrophes.
const prose = (html) => html
  .replace(/<h1>[\s\S]*?<\/h1>/g, '')
  .replace(/<(\/?)h[23]>/g, '<$1h2>').replace(/<(\/?)h[456]>/g, '<$1h3>')
  .replace(/<(h[23])>\s*<strong>([\s\S]*?)<\/strong>\s*<\/\1>/g, '<$1>$2</$1>')
  .replace(/TrustLogix Global(&#8217;|’)(?![a-z])/g, 'TrustLogix Global$1s')
  .trim();

const aside = (items) => `<aside class="side-col">${items}
      <div class="side-card side-card--dark">
        <h2>Need help shipping?</h2>
        <p>Call <a href="tel:+12567923163">+1 256-792-3163</a> or email <a href="mailto:mail@trustlogixs.com">mail@trustlogixs.com</a>.</p>
        <a class="btn btn--red" href="/contact">Contact us</a>
      </div>
    </aside>`;

blog.forEach((post, i) => {
  const more = blog.filter((p) => p !== post).slice(0, 4);
  page(`blog/${post.slug}`, {
    current: '/blog', title: post.title, crumbs: [['Blog', '/blog']],
    description: sentenceFrom(post.html, 155),
    lead: `<time datetime="${post.date}">${longDate(post.date)}</time>`,
    body: `<section class="section">
  <div class="container reading">
    <article class="prose">
      <img class="prose__cover" src="${image(i)}" width="899" height="674" alt="">
      ${prose(post.html)}
    </article>
    ${aside(`
      <div class="side-card"><h2>More articles</h2><ul>${more.map((p) => `<li><a href="/blog/${p.slug}">${p.title}</a></li>`).join('')}</ul></div>`)}
  </div>
</section>
${cta}`,
  });
});

/* ---------- 5. Legal pages ---------- */
const legalPage = (file, title, description, html, updated) => {
  const contents = [];
  const body = prose(html).replace(/<h2>([\s\S]*?)<\/h2>/g, (m, text) => {
    const label = text.replace(/<[^>]+>/g, '').trim();
    const id = label.toLowerCase().replace(/&[#a-z0-9]+;/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    contents.push(`<li><a href="#${id}">${label}</a></li>`);
    return `<h2 id="${id}">${label}</h2>`;
  });
  page(file, {
    title, description, lead: `Last updated ${longDate(updated)}`,
    body: `<section class="section">
  <div class="container reading">
    <article class="prose">
      ${body}
    </article>
    ${aside(contents.length > 1 ? `\n      <nav class="side-card" aria-label="On this page"><h2>On this page</h2><ul>${contents.join('')}</ul></nav>` : '')}
  </div>
</section>`,
  });
};

legalPage('terms', 'Terms &amp; Conditions', 'The terms that apply to TrustLogix Global services.', legal.terms.html, legal.terms.modified);
legalPage('privacy', 'Privacy Policy', 'How TrustLogix Global collects, uses and protects your information.', legal.privacy.html, legal.privacy.modified);
// The old refund page was empty, so this shows the refund section of the Terms word for word.
const refunds = must(prose(legal.terms.html), /<h2>[^<]*Cancellations and Refunds[\s\S]*?(?=<h2>)/, 'the refund section in the terms');
legalPage('refunds', 'Cancellations &amp; Refunds', 'Cancellation and refund terms for TrustLogix Global bookings.',
  `${refunds}<p>This is section 5 of our <a href="/terms">Terms &amp; Conditions</a>.</p>`, legal.terms.modified);

/* ---------- 6. Tracking and customer account (served by the app) ---------- */
const appPage = ({ file, title, description, lead, robots, crumbTitle, extra = '', css = '', content }) => write(`app/public/${file}`, `<!-- Built by tools/build-pages.mjs: edit that file, not this one. -->
${head({ title, description, robots, extraHead: `
  ${css}<link rel="stylesheet" href="/app-static/shared/base.css">
  <link rel="stylesheet" href="/app-static/track/track.css">
  <link rel="stylesheet" href="/css/app-pages.css?v=1">` }).replace('<!doctype html>\n', '')}
<body>
${sprite}
${banner({ title: crumbTitle, lead, extra })}
${content}
${footer}
${toTop}
<script src="/${script}" defer></script>
`.replace(/^/, '<!doctype html>\n') + '</body>\n</html>\n');

appPage({
  file: 'track/index.html', title: 'Track your shipment', crumbTitle: 'Track your shipment',
  description: 'Track your TrustLogix Global shipment live on the map.', lead: 'Enter your tracking number to see where your shipment is.',
  css: '<link rel="stylesheet" href="/vendor/leaflet/leaflet.css">\n  ',
  extra: `
    <form id="form" class="trackform" role="search">
      <input id="number" name="number" required maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="Enter tracking number" aria-label="Tracking number">
      <button class="btn btn--red" type="submit">Track now</button>
    </form>`,
  content: `<main id="result" aria-live="polite"></main>
<p class="foot"><a href="/account">Customer sign in</a> <span id="foot"></span></p>
<script src="/vendor/leaflet/leaflet.js"></script>
<script type="module" src="/app-static/track/track.js"></script>`,
});

appPage({
  file: 'account/index.html', title: 'My shipments', crumbTitle: 'Customer account',
  description: 'Sign in to see your TrustLogix Global shipments.', lead: 'See your shipments and their latest status.',
  robots: '\n  <meta name="robots" content="noindex, nofollow">',
  content: `<main id="root" class="account" aria-live="polite"></main>
<script type="module" src="/app-static/account/account.js"></script>`,
});

console.log(`Built ${blog.length} articles, 10 site pages, tracking and account.`);
