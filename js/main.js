/* TrustLogix Global: home page interactions (no dependencies) */
(() => {
  const $ = (s, c = document) => c.querySelector(s);
  const $$ = (s, c = document) => [...c.querySelectorAll(s)];
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* ---------- Header: scrolled state + back-to-top ---------- */
  const header = $('#header');
  const toTop = $('#toTop');
  let ticking = false;
  const onScroll = () => {
    const y = scrollY;
    header.classList.toggle('is-scrolled', y > 8);
    toTop.classList.toggle('is-visible', y > 900);
    ticking = false;
  };
  addEventListener('scroll', () => { if (!ticking) { requestAnimationFrame(onScroll); ticking = true; } }, { passive: true });
  onScroll();
  toTop.addEventListener('click', () => scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' }));

  /* ---------- Mobile nav ---------- */
  const burger = $('#burger');
  const nav = $('#nav');
  const setNav = (open) => {
    burger.setAttribute('aria-expanded', String(open));
    burger.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
    nav.classList.toggle('is-open', open);
    header.classList.toggle('nav-open', open);
    document.body.classList.toggle('no-scroll', open);
  };
  burger.addEventListener('click', () => {
    const open = burger.getAttribute('aria-expanded') !== 'true';
    setNav(open);
    if (open) setTimeout(() => $('#navClose').focus(), 100);
  });
  [$('#navClose'), $('#navBackdrop')].forEach((el) => el.addEventListener('click', () => { setNav(false); burger.focus(); }));
  addEventListener('keydown', (e) => { if (e.key === 'Escape') { setNav(false); closeDrops(); } });
  matchMedia('(min-width: 1024px)').addEventListener('change', (e) => e.matches && setNav(false));
  $$('.nav a').forEach((a) => a.addEventListener('click', () => setNav(false)));

  /* ---------- Services dropdown (click / keyboard) ---------- */
  const drops = $$('.nav__item--drop');
  const closeDrops = () => drops.forEach((d) => { d.classList.remove('is-open'); $('.nav__drop-btn', d).setAttribute('aria-expanded', 'false'); });
  drops.forEach((d) => {
    const btn = $('.nav__drop-btn', d);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const open = !d.classList.contains('is-open');
      closeDrops();
      d.classList.toggle('is-open', open);
      btn.setAttribute('aria-expanded', String(open));
    });
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.nav__item--drop')) closeDrops(); });

  /* ---------- Reveal on scroll (with stagger per group) ---------- */
  const reveals = $$('.reveal');
  if ('IntersectionObserver' in window && !reduceMotion) {
    const groups = new Map();
    reveals.forEach((el) => {
      const parent = el.parentElement;
      const i = groups.get(parent) || 0;
      el.style.setProperty('--d', `${Math.min(i, 6) * 0.08}s`);
      groups.set(parent, i + 1);
    });
    const io = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { en.target.classList.add('is-in'); io.unobserve(en.target); } });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
    reveals.forEach((el) => io.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add('is-in'));
  }

  /* ---------- Counters ---------- */
  const counters = $$('[data-count]');
  const runCount = (el) => {
    const target = +el.dataset.count;
    if (reduceMotion) { el.textContent = target; return; }
    const dur = 1600; const t0 = performance.now();
    const step = (t) => {
      const p = Math.min((t - t0) / dur, 1);
      el.textContent = Math.round(target * (1 - Math.pow(1 - p, 4)));
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  if ('IntersectionObserver' in window) {
    const cio = new IntersectionObserver((entries) => {
      entries.forEach((en) => { if (en.isIntersecting) { runCount(en.target); cio.unobserve(en.target); } });
    }, { threshold: 0.6 });
    counters.forEach((c) => cio.observe(c));
  } else counters.forEach((c) => (c.textContent = c.dataset.count));

  /* ---------- Testimonial carousel (scroll-snap + controls) ---------- */
  $$('[data-carousel]').forEach((root) => {
    const track = $('.carousel__track', root);
    const slides = $$('.quote', track);
    const dotsWrap = $('.carousel__dots', root);
    const go = (i) => {
      const idx = Math.max(0, Math.min(i, slides.length - 1));
      const pad = parseFloat(getComputedStyle(track).scrollPaddingInlineStart) || 0;
      track.scrollTo({ left: slides[idx].offsetLeft - pad - track.offsetLeft * 0, behavior: reduceMotion ? 'auto' : 'smooth' });
    };
    const dots = slides.map((_, i) => {
      const b = document.createElement('button');
      b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-label', `Testimonial ${i + 1}`);
      b.addEventListener('click', () => go(i));
      dotsWrap.appendChild(b);
      return b;
    });
    const current = () => {
      const pad = parseFloat(getComputedStyle(track).scrollPaddingInlineStart) || 0;
      let best = 0, min = Infinity;
      slides.forEach((s, i) => { const d = Math.abs(s.offsetLeft - pad - track.scrollLeft); if (d < min) { min = d; best = i; } });
      return best;
    };
    const sync = () => { const c = current(); dots.forEach((d, i) => d.setAttribute('aria-selected', String(i === c))); };
    let raf;
    track.addEventListener('scroll', () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(sync); }, { passive: true });
    $('[data-prev]', root).addEventListener('click', () => go(current() - 1));
    $('[data-next]', root).addEventListener('click', () => {
      const atEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 4;
      go(atEnd ? 0 : current() + 1);
    });
    track.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowRight') { e.preventDefault(); go(current() + 1); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); go(current() - 1); }
    });
    sync();
  });

  /* ---------- FAQ: keep one open at a time ---------- */
  const accs = $$('.acc');
  accs.forEach((d) => d.addEventListener('toggle', () => { if (d.open) accs.forEach((o) => o !== d && (o.open = false)); }));

  /* ---------- Hero slider ---------- */
  const hs = $('#heroSlider');
  if (hs) {
    const slides = $$('.hs-slide', hs);
    const dots   = $$('[data-hs-go]', hs);
    const curEl  = $('[data-hs-cur]', hs);
    const prev   = $('[data-hs-prev]', hs);
    const next   = $('[data-hs-next]', hs);
    const AUTO   = 6000;
    let i = 0, timer = null;

    const go = (n) => {
      i = (n + slides.length) % slides.length;
      slides.forEach((s, k) => {
        const on = k === i;
        s.classList.toggle('is-active', on);
        s.setAttribute('aria-hidden', on ? 'false' : 'true');
      });
      dots.forEach((d, k) => {
        const on = k === i;
        d.classList.toggle('is-active', on);
        d.setAttribute('aria-selected', on ? 'true' : 'false');
      });
      if (curEl) curEl.textContent = String(i + 1).padStart(2, '0');
    };
    const nextSlide = () => go(i + 1);
    const prevSlide = () => go(i - 1);
    const start = () => { if (reduceMotion) return; stop(); timer = setInterval(nextSlide, AUTO); };
    const stop  = () => { if (timer) { clearInterval(timer); timer = null; } };

    next && next.addEventListener('click', () => { nextSlide(); start(); });
    prev && prev.addEventListener('click', () => { prevSlide(); start(); });
    dots.forEach((d, k) => d.addEventListener('click', () => { go(k); start(); }));

    hs.addEventListener('mouseenter', stop);
    hs.addEventListener('mouseleave', start);
    document.addEventListener('visibilitychange', () => document.hidden ? stop() : start());

    // Swipe
    let sx = 0;
    hs.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; stop(); }, { passive: true });
    hs.addEventListener('touchend',   (e) => {
      const dx = (e.changedTouches[0].clientX - sx);
      if (Math.abs(dx) > 40) (dx < 0 ? nextSlide : prevSlide)();
      start();
    });

    start();
  }

  /* ---------- Footer year ---------- */
  const yr = $('#year'); if (yr) yr.textContent = new Date().getFullYear();
})();
