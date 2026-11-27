import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';

gsap.registerPlugin(ScrollTrigger);

const root = document.documentElement;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const finePointer = window.matchMedia('(pointer: fine) and (min-width: 1024px)').matches;
const $$ = <T extends Element = HTMLElement>(sel: string, scope: ParentNode = document) =>
  Array.from(scope.querySelectorAll<T & Element>(sel)) as T[];

let lenis: Lenis | null = null;

/* --------------------------------------------------------------------------
   Rolagem suave (somente desktop com mouse; mobile mantém a rolagem nativa)
   -------------------------------------------------------------------------- */
function initSmoothScroll() {
  if (reduceMotion || !finePointer) return;
  lenis = new Lenis({ duration: 1.15, easing: (t) => 1 - Math.pow(1 - t, 4) });
  lenis.on('scroll', ScrollTrigger.update);
  gsap.ticker.add((time) => lenis?.raf(time * 1000));
  gsap.ticker.lagSmoothing(0);
}

/* Âncoras internas respeitando a altura do header */
function initAnchors() {
  document.addEventListener('click', (e) => {
    const link = (e.target as Element).closest<HTMLAnchorElement>('a[href^="#"]');
    if (!link) return;
    const id = link.getAttribute('href')!;
    const target = id === '#top' ? document.body : document.querySelector<HTMLElement>(id);
    if (!target) return;
    e.preventDefault();
    closeMenu();
    if (lenis) {
      lenis.scrollTo(id === '#top' ? 0 : target, { offset: id === '#top' ? 0 : -8 });
    } else {
      const top = id === '#top' ? 0 : target.getBoundingClientRect().top + window.scrollY - 8;
      window.scrollTo({ top, behavior: reduceMotion ? 'auto' : 'smooth' });
    }
    if (id !== '#top') {
      history.replaceState(null, '', id);
      target.setAttribute('tabindex', '-1');
      target.focus({ preventScroll: true });
    }
  });
}

/* --------------------------------------------------------------------------
   Header: fundo ao rolar, esconde ao descer e volta ao subir
   -------------------------------------------------------------------------- */
function initHeader() {
  const header = document.querySelector<HTMLElement>('[data-header]');
  if (!header) return;
  let lastY = window.scrollY;
  let ticking = false;

  const update = () => {
    const y = window.scrollY;
    header.classList.toggle('is-scrolled', y > 24);
    const goingDown = y > lastY;
    const menuOpen = document.querySelector('[data-menu]')?.classList.contains('is-open');
    header.classList.toggle('is-hidden', goingDown && y > window.innerHeight * 0.6 && !menuOpen);
    lastY = y;
    ticking = false;
  };
  window.addEventListener(
    'scroll',
    () => {
      if (!ticking) {
        requestAnimationFrame(update);
        ticking = true;
      }
    },
    { passive: true },
  );
  update();

  // Link ativo na navegação
  const links = $$<HTMLAnchorElement>('[data-nav-link]');
  links.forEach((link) => {
    const section = document.querySelector(link.getAttribute('href')!);
    if (!section) return;
    ScrollTrigger.create({
      trigger: section,
      start: 'top 50%',
      end: 'bottom 50%',
      onToggle: (self) => {
        if (self.isActive) links.forEach((l) => l.setAttribute('aria-current', String(l === link)));
        else link.setAttribute('aria-current', 'false');
      },
    });
  });
}

/* --------------------------------------------------------------------------
   Menu mobile
   -------------------------------------------------------------------------- */
const menu = document.querySelector<HTMLElement>('[data-menu]');
const toggle = document.querySelector<HTMLButtonElement>('[data-menu-toggle]');

function setMenu(open: boolean) {
  if (!menu || !toggle) return;
  menu.classList.toggle('is-open', open);
  menu.setAttribute('aria-hidden', String(!open));
  toggle.setAttribute('aria-expanded', String(open));
  const label = toggle.querySelector('[data-menu-label]');
  if (label) label.textContent = open ? 'Fechar' : 'Menu';
  $$<HTMLElement>('[data-menu-link]', menu).forEach((a) => (a.tabIndex = open ? 0 : -1));
  document.body.style.overflow = open ? 'hidden' : '';
  root.classList.toggle('menu-open', open);
  if (open) {
    lenis?.stop();
    document.querySelector<HTMLElement>('[data-header]')?.classList.remove('is-hidden');
  } else lenis?.start();
}
function closeMenu() {
  if (menu?.classList.contains('is-open')) setMenu(false);
}
function initMenu() {
  toggle?.addEventListener('click', () => setMenu(!menu?.classList.contains('is-open')));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && menu?.classList.contains('is-open')) {
      setMenu(false);
      toggle?.focus();
    }
  });
  window.matchMedia('(min-width: 1024px)').addEventListener('change', (e) => e.matches && closeMenu());
}

/* --------------------------------------------------------------------------
   Serviços: item ativo conforme a rolagem troca a imagem fixa
   -------------------------------------------------------------------------- */
function initServices() {
  const section = document.querySelector('[data-services]');
  if (!section) return;
  const items = $$<HTMLElement>('[data-service]', section);
  const slides = $$<HTMLElement>('[data-service-slide]', section);
  const counter = section.querySelector('[data-service-counter]');
  let current = 0;

  // Pré-carrega as imagens do quadro fixo antes da seção chegar à tela
  const io = new IntersectionObserver(
    (entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      slides.forEach((s) => s.querySelector('img')?.setAttribute('loading', 'eager'));
      io.disconnect();
    },
    { rootMargin: '100% 0px' },
  );
  io.observe(section);

  const setActive = (index: number) => {
    if (index === current) return;
    slides.forEach((s, i) => {
      s.classList.toggle('is-prev', i === current);
      s.classList.toggle('is-active', i === index);
    });
    items.forEach((it, i) => it.classList.toggle('is-active', i === index));
    if (counter) counter.textContent = String(index + 1).padStart(2, '0');
    current = index;
  };

  const mm = gsap.matchMedia();
  mm.add('(min-width: 1024px)', () => {
    items.forEach((item, i) => {
      ScrollTrigger.create({
        trigger: item,
        start: 'top 55%',
        end: 'bottom 55%',
        onToggle: (self) => self.isActive && setActive(i),
      });
      item.addEventListener('mouseenter', () => setActive(i));
    });
  });
}

/* --------------------------------------------------------------------------
   Animações de rolagem
   -------------------------------------------------------------------------- */
function initReveals() {
  // Textos e blocos: entrada suave com pequenas variações de tempo
  ScrollTrigger.batch('[data-reveal]', {
    start: 'top 88%',
    once: true,
    onEnter: (batch) =>
      gsap.to(batch, {
        opacity: 1,
        y: 0,
        duration: 1.1,
        ease: 'power3.out',
        stagger: { each: 0.08, from: 'start' },
        overwrite: true,
      }),
  });

  // Títulos em linhas mascaradas
  $$('[data-lines]').forEach((title) => {
    gsap.to($$('.line > span', title), {
      yPercent: 0,
      y: 0,
      duration: 1.25,
      ease: 'expo.out',
      stagger: 0.09,
      scrollTrigger: { trigger: title, start: 'top 85%', once: true },
    });
  });

  // Imagens reveladas por máscara (clip-path) com leve zoom de saída
  $$('[data-mask]').forEach((el, i) => {
    const dir = el.getAttribute('data-mask');
    const img = el.querySelector('img');
    const tl = gsap.timeline({
      scrollTrigger: { trigger: el, start: 'top 85%', once: true },
      defaults: { ease: 'expo.inOut' },
    });
    const from =
      dir === 'left'
        ? 'inset(0% 100% 0% 0%)'
        : dir === 'right'
          ? 'inset(0% 0% 0% 100%)'
          : 'inset(100% 0% 0% 0%)';
    tl.fromTo(el, { clipPath: from }, { clipPath: 'inset(0% 0% 0% 0%)', duration: 1.35 + (i % 3) * 0.1 });
    if (img && !el.hasAttribute('data-parallax')) {
      tl.fromTo(img, { scale: 1.25 }, { scale: 1, duration: 1.9, ease: 'expo.out' }, 0);
    }
    if (dir === 'left' || dir === 'right') tl.duration(1.5);
  });

  // Réguas que se desenham
  $$('[data-rule]').forEach((rule) => {
    gsap.to(rule, {
      scaleX: 1,
      duration: 1.4,
      ease: 'expo.out',
      scrollTrigger: { trigger: rule, start: 'top 90%', once: true },
    });
  });
}

function initScrub() {
  // Parallax discreto: imagem desloca dentro do quadro
  $$('[data-parallax]').forEach((frame) => {
    const img = frame.querySelector('img');
    if (!img) return;
    gsap.fromTo(
      img,
      { yPercent: -6, scale: 1.04 },
      {
        yPercent: 6,
        scale: 1,
        ease: 'none',
        scrollTrigger: { trigger: frame, start: 'top bottom', end: 'bottom top', scrub: true },
      },
    );
  });

  // Hero: zoom muito sutil e texto se afastando ao rolar
  const heroImg = document.querySelector('[data-hero-media] img');
  const heroCopy = document.querySelector('[data-hero-copy]');
  if (heroImg) {
    gsap.to(heroImg, {
      scale: 1.08,
      yPercent: 4,
      ease: 'none',
      scrollTrigger: { trigger: '.hero', start: 'top top', end: 'bottom top', scrub: true },
    });
  }
  if (heroCopy) {
    gsap.to(heroCopy, {
      yPercent: -10,
      opacity: 0.25,
      ease: 'none',
      scrollTrigger: { trigger: '.hero', start: '30% top', end: 'bottom top', scrub: true },
    });
  }

  // Declaração "Sobre": palavras acendem conforme a leitura
  $$('[data-words]').forEach((p) => {
    const words = $$('.word', p);
    gsap.fromTo(
      words,
      { opacity: 0.5 },
      {
        opacity: 1,
        ease: 'none',
        stagger: 0.1,
        scrollTrigger: { trigger: p, start: 'top 80%', end: 'bottom 45%', scrub: 0.6 },
      },
    );
  });

  // Diferenciais: cada título ganha contraste ao cruzar o centro da tela
  $$('[data-diff]').forEach((row) => {
    const title = row.querySelector('.diff__title');
    if (!title) return;
    gsap.fromTo(
      title,
      { color: '#7a8491' },
      {
        color: '#0a0e13',
        ease: 'none',
        scrollTrigger: { trigger: row, start: 'top 78%', end: 'top 48%', scrub: 0.4 },
      },
    );
  });

  // Galeria: velocidades levemente diferentes por peça
  const mm = gsap.matchMedia();
  mm.add('(min-width: 768px)', () => {
    $$('[data-speed]').forEach((el) => {
      const speed = parseFloat(el.dataset.speed || '1');
      gsap.fromTo(
        el,
        { y: () => (1 - speed) * 400 },
        {
          y: () => -(1 - speed) * 400,
          ease: 'none',
          scrollTrigger: { trigger: el, start: 'top bottom', end: 'bottom top', scrub: true, invalidateOnRefresh: true },
        },
      );
    });
  });

  // Palavra do rodapé sobe ao final da página
  const word = document.querySelector('[data-footer-word]');
  if (word) {
    gsap.fromTo(
      word,
      { yPercent: 60 },
      {
        yPercent: 0,
        ease: 'none',
        scrollTrigger: { trigger: word, start: 'top bottom', end: 'bottom bottom', scrub: true },
      },
    );
  }
}

/* --------------------------------------------------------------------------
   Inicialização
   -------------------------------------------------------------------------- */
function init() {
  clearTimeout((window as unknown as { __motionFallback?: number }).__motionFallback);

  initMenu();
  initAnchors();

  if (reduceMotion) {
    root.classList.remove('js-motion');
    initHeader();
    initServices();
    return;
  }

  initSmoothScroll();
  initHeader();
  initServices();
  initReveals();
  initScrub();

  // Recalcula posições após o carregamento das imagens e fontes
  window.addEventListener('load', () => ScrollTrigger.refresh());
  document.fonts?.ready.then(() => ScrollTrigger.refresh());
}

init();
