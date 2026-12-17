/* OpenDrip landing page: nav, copy buttons, reveal animations and the live hero demo. */

document.documentElement.classList.add('js');

/* --------------------------------- nav ---------------------------------- */

const nav = document.getElementById('nav');
const navLinks = document.getElementById('nav-links');
const navToggle = document.getElementById('nav-toggle');

function onScroll() {
  nav?.classList.toggle('is-scrolled', window.scrollY > 8);
}
window.addEventListener('scroll', onScroll, { passive: true });
onScroll();

function closeMenu() {
  navLinks?.classList.remove('is-open');
  navToggle?.setAttribute('aria-expanded', 'false');
}

navToggle?.addEventListener('click', () => {
  const open = navLinks.classList.toggle('is-open');
  navToggle.setAttribute('aria-expanded', String(open));
});
navLinks?.addEventListener('click', (e) => {
  if (e.target.closest('a')) closeMenu();
});
document.addEventListener('click', (e) => {
  if (!navLinks?.classList.contains('is-open')) return;
  if (!e.target.closest('#nav-links') && !e.target.closest('#nav-toggle')) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeMenu();
});

/* ----------------------------- reveal on scroll -------------------------- */

const goodCard = document.getElementById('compare-good');
if (goodCard && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          goodCard.classList.add('is-visible');
          io.disconnect();
        }
      }
    },
    { threshold: 0.25 },
  );
  io.observe(goodCard);
} else {
  goodCard?.classList.add('is-visible');
}

/* -------------------------------- copy code ------------------------------ */

for (const btn of document.querySelectorAll('[data-copy]')) {
  btn.addEventListener('click', async () => {
    const text = btn.getAttribute('data-copy') || '';
    const original = btn.textContent;
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try {
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      ta.remove();
    }
    btn.textContent = ok ? 'Copied!' : 'Press ⌘C';
    setTimeout(() => {
      btn.textContent = original;
    }, 1600);
  });
}

/* ------------------------------- faq accordion --------------------------- */

const faqItems = Array.from(document.querySelectorAll('.faq-item'));
for (const item of faqItems) {
  item.addEventListener('toggle', () => {
    if (!item.open) return;
    for (const other of faqItems) {
      if (other !== item && other.open) other.open = false;
    }
  });
}

/* -------------------------------- hero demo ------------------------------ */

const DEMO_TEXT =
  "The development of the internet began in the late 1960s as a U.S. Department of Defense project called ARPANET. By the 1980s, TCP/IP protocols connected diverse networks, and Tim Berners-Lee's World Wide Web transformed the internet into a public platform.";
const DEMO_WORDS = DEMO_TEXT.split(' ');
const TYPO_INDEX = 34; // "the" before "internet"

const demoText = document.getElementById('demo-text');
const demoCaret = document.getElementById('demo-caret');
const demoWords = document.getElementById('demo-words');
const demoClock = document.getElementById('demo-clock');
const demoBar = document.getElementById('demo-bar-fill');
const demoLive = document.getElementById('demo-live');
const demoLiveText = document.getElementById('demo-live-text');
const demoList = document.getElementById('demo-timeline');
const demoReplay = document.getElementById('demo-replay');
const demoCard = document.querySelector('.demo-card');

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function fmtClock(totalMinutes) {
  const base = 9 * 60; // 9:00 AM
  const m = (base + totalMinutes) % (24 * 60);
  const h24 = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  const suffix = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${mm} ${suffix}`;
}

function buildBeats() {
  const beats = [];
  const push = (b) => beats.push(b);
  push({ type: 'timeline', item: { time: '9:00 AM', label: 'Started writing', dot: '' } });
  for (let i = 0; i < DEMO_WORDS.length; i++) {
    const word = DEMO_WORDS[i];
    const isLast = i === DEMO_WORDS.length - 1;
    const space = isLast ? '' : ' ';
    if (i === 19) push({ type: 'timeline', item: { time: '9:14 AM', label: 'Continued writing', detail: '+19 words', dot: '' } });
    if (i === 30) push({ type: 'timeline', item: { time: '9:47 AM', label: 'Continued writing', detail: '+11 words', dot: '' } });
    if (i === TYPO_INDEX) {
      push({ type: 'insert', text: 'teh', words: 0, delay: 170 });
      push({ type: 'wait', delay: 680 });
      push({ type: 'delete', chars: 3, delay: 230 });
      push({ type: 'insert', text: 'the', words: 1, delay: 520 });
      push({ type: 'timeline', item: { time: '9:52 AM', label: 'Fixed a typo', detail: '“teh” → “the”', dot: 'amber' } });
    } else {
      const delay = 105 + Math.random() * 85 + (word.length > 8 ? 40 : 0);
      push({ type: 'insert', text: word + space, words: 1, delay });
    }
    if (/\.$/.test(word)) push({ type: 'wait', delay: 820 });
    else if (/,$/.test(word)) push({ type: 'wait', delay: 340 });
  }
  push({ type: 'timeline', item: { time: '10:02 AM', label: 'Finished writing', detail: `${DEMO_WORDS.length} words`, dot: 'ok' } });
  push({ type: 'done' });
  return beats;
}

const beats = buildBeats();
let beatIndex = 0;
let timer = null;
let demoStr = '';
let demoWordsDone = 0;
let demoPaused = false;
let demoFinished = false;
let demoStarted = false;

function renderDemoText() {
  if (demoText) demoText.textContent = demoStr;
  if (demoWords) demoWords.textContent = `${demoWordsDone} / ${DEMO_WORDS.length} words`;
  if (demoBar) demoBar.style.width = `${Math.round((demoWordsDone / DEMO_WORDS.length) * 100)}%`;
  if (demoClock) demoClock.textContent = fmtClock(Math.round((demoWordsDone / DEMO_WORDS.length) * 62));
}

function addTimelineItem(item) {
  if (!demoList) return;
  const li = document.createElement('li');
  const time = document.createElement('span');
  time.className = 't-time';
  time.textContent = item.time;
  const dot = document.createElement('span');
  dot.className = `t-dot ${item.dot ? `t-${item.dot}` : ''}`.trim();
  const label = document.createElement('span');
  label.className = 't-label';
  label.textContent = item.label;
  li.append(time, dot, label);
  if (item.detail) {
    const detail = document.createElement('span');
    detail.className = 't-detail';
    detail.textContent = item.detail;
    li.append(detail);
  }
  demoList.append(li);
}

function applyBeat(beat) {
  if (beat.type === 'insert') {
    demoStr += beat.text;
    demoWordsDone += beat.words || 0;
    renderDemoText();
  } else if (beat.type === 'delete') {
    demoStr = demoStr.slice(0, -beat.chars);
    renderDemoText();
  } else if (beat.type === 'timeline') {
    addTimelineItem(beat.item);
  } else if (beat.type === 'done') {
    demoFinished = true;
    demoLive?.classList.add('is-done');
    if (demoLiveText) demoLiveText.textContent = 'Done';
    demoCaret?.classList.add('is-paused');
  }
}

function scheduleNext() {
  if (demoPaused || !demoStarted || beatIndex >= beats.length) return;
  const beat = beats[beatIndex];
  const delay = beat.type === 'wait' ? beat.delay : beat.delay ?? 0;
  timer = setTimeout(() => {
    if (demoPaused) return;
    if (beat.type !== 'wait') applyBeat(beat);
    beatIndex++;
    scheduleNext();
  }, delay);
}

function resetDemo() {
  clearTimeout(timer);
  beatIndex = 0;
  demoStr = '';
  demoWordsDone = 0;
  demoFinished = false;
  if (demoList) demoList.textContent = '';
  demoLive?.classList.remove('is-done');
  if (demoLiveText) demoLiveText.textContent = 'Live';
  demoCaret?.classList.remove('is-paused');
  renderDemoText();
}

function startDemo() {
  resetDemo();
  if (reduceMotion) {
    // Show the finished state without motion.
    for (const beat of beats) {
      if (beat.type === 'wait') continue;
      applyBeat(beat);
    }
    beatIndex = beats.length;
    demoStarted = true;
    return;
  }
  demoStarted = true;
  scheduleNext();
}

demoReplay?.addEventListener('click', startDemo);

// Pause the demo when it scrolls out of view or the tab is hidden.
if (demoCard && 'IntersectionObserver' in window) {
  const vis = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        const wasPaused = demoPaused;
        demoPaused = !entry.isIntersecting || document.hidden;
        if (wasPaused && !demoPaused && !demoFinished && demoStarted) scheduleNext();
      }
    },
    { threshold: 0.15 },
  );
  vis.observe(demoCard);
  document.addEventListener('visibilitychange', () => {
    const wasPaused = demoPaused;
    demoPaused = document.hidden;
    if (wasPaused && !demoPaused && !demoFinished && demoStarted) scheduleNext();
  });
}

startDemo();
