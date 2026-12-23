/* OpenDrip marketing site — "Type and nothing else".
   Progressive enhancement only: every section reads without JS. This adds the live touches:
   command filtering, copy buttons, measured type, reveals and the two native scroll scenes. */

"use strict";

const root = document.documentElement;
root.classList.add("js");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersReduced = () => reduceMotion.matches;

const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mix = (a, b, t) => a + (b - a) * t;
const seg = (p, a, b) => clamp01((p - a) / (b - a));

/* ------------------------- reveal the app links ------------------------- */
/* Only show "Open app" when the page is actually served by OpenDrip.
   The static GitHub Pages export has no backend, so the links stay hidden. */

(async () => {
  const links = document.querySelectorAll("[data-app-link]");
  if (!links.length) return;
  try {
    const res = await fetch("api/status", { headers: { accept: "application/json" }, cache: "no-store" });
    if (!res.ok) return;
    const type = res.headers.get("content-type") || "";
    if (!type.includes("json")) return;
    const data = await res.json();
    if (data && data.name === "OpenDrip") {
      links.forEach((link) => { link.hidden = false; });
    }
  } catch {
    /* Static host or offline: keep the links hidden. */
  }
})();

/* --------------------------- command palette ---------------------------- */

const cmd = document.querySelector(".cmd");
if (cmd) {
  const input = document.getElementById("cmd-filter");
  const list = document.getElementById("cmd-list");
  const items = [...cmd.querySelectorAll(".cmd-item")];
  const empty = cmd.querySelector(".cmd-empty");
  let selected = Math.max(0, items.findIndex((item) => item.classList.contains("is-selected")));

  const visibleItems = () => items.filter((item) => !item.hidden);

  const paint = (item, on) => {
    item.classList.toggle("is-selected", on);
    const row = item.querySelector(".cmd-row");
    const sentence = item.querySelector(".cmd-sentence");
    if (row) row.setAttribute("aria-expanded", on ? "true" : "false");
    if (sentence) sentence.hidden = !on;
  };

  const select = (index, { focus = false } = {}) => {
    const vis = visibleItems();
    if (!vis.length) return;
    const item = vis[((index % vis.length) + vis.length) % vis.length];
    items.forEach((it) => paint(it, it === item));
    selected = items.indexOf(item);
    if (focus) {
      const row = item.querySelector(".cmd-row");
      if (row) row.focus();
    }
  };

  const step = (delta, focus = false) => {
    const vis = visibleItems();
    if (!vis.length) return;
    const at = vis.indexOf(items[selected]);
    select((at < 0 ? 0 : at) + delta, { focus });
  };

  const applyFilter = () => {
    const q = (input && input.value ? input.value : "").trim().toLowerCase();
    items.forEach((item) => {
      item.hidden = !!q && !item.textContent.toLowerCase().includes(q);
    });
    const vis = visibleItems();
    if (empty) empty.hidden = vis.length > 0;
    if (list) list.hidden = vis.length === 0;
    if (!vis.length) {
      items.forEach((item) => paint(item, false));
      return;
    }
    if (!items[selected] || items[selected].hidden) select(items.indexOf(vis[0]));
    else select(selected);
  };

  items.forEach((item, i) => {
    const row = item.querySelector(".cmd-row");
    if (row) {
      row.addEventListener("click", () => select(i));
    }
    item.addEventListener("pointerenter", () => {
      if (!item.hidden && selected !== i) select(i);
    });
  });

  if (list) {
    list.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        step(1, true);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        step(-1, true);
      } else if (event.key === "Home") {
        event.preventDefault();
        select(0, { focus: true });
      } else if (event.key === "End") {
        event.preventDefault();
        select(items.length - 1, { focus: true });
      } else if (event.key === "Escape" && input) {
        event.preventDefault();
        input.focus();
      }
    });
  }

  if (input) {
    input.addEventListener("input", applyFilter);
    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        step(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        step(-1);
      } else if (event.key === "Enter") {
        const item = items[selected];
        const row = item && !item.hidden ? item.querySelector(".cmd-row") : null;
        if (row) {
          event.preventDefault();
          row.focus();
        }
      } else if (event.key === "Escape") {
        if (input.value) {
          input.value = "";
          applyFilter();
        }
        input.blur();
      }
    });
  }

  applyFilter();
}

/* ------------------------------ copy buttons ---------------------------- */

document.querySelectorAll("[data-copy]").forEach((btn) => {
  const label = btn.textContent;
  let timer = 0;
  btn.addEventListener("click", async () => {
    const text = btn.getAttribute("data-copy") || "";
    let ok = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.position = "fixed";
      ta.style.top = "0";
      ta.style.left = "-9999px";
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand("copy"); } catch { ok = false; }
      ta.remove();
    }
    if (!ok) return;
    btn.textContent = "Copied";
    window.clearTimeout(timer);
    timer = window.setTimeout(() => { btn.textContent = label; }, 1600);
  });
});

/* --------------------------- measured wordmarks -------------------------- */
/* Elements that must run edge to edge are sized from their own text width, not from a vw guess.
   Each fitter keeps a CSS fallback so no-JS and first paint look right. */

const PROBE = 100;

const textWidth = (el) => {
  if (!el) return 0;
  const range = document.createRange();
  range.selectNodeContents(el);
  return range.getBoundingClientRect().width;
};

const contentWidth = (el) => {
  if (!el) return 0;
  const cs = getComputedStyle(el);
  return el.clientWidth - parseFloat(cs.paddingLeft || 0) - parseFloat(cs.paddingRight || 0);
};

const fitters = [];

const addFitter = (fit) => { fitters.push(fit); fit(); };

/* Hero title: line 1 sets the measure; two lines share the size. */
const heroTitle = document.querySelector(".hero-title");
if (heroTitle) {
  const lineOne = heroTitle.querySelector(".hero-line:first-child > span");
  if (lineOne) {
    addFitter(() => {
      const available = heroTitle.clientWidth;
      if (available <= 0) return;
      const prev = heroTitle.style.fontSize;
      heroTitle.style.fontSize = `${PROBE}px`;
      const natural = textWidth(lineOne);
      if (natural > 0) heroTitle.style.fontSize = `${((PROBE * (available - 1)) / natural).toFixed(2)}px`;
      else heroTitle.style.fontSize = prev;
    });
  }
}

/* Showcase specimen words: each word fills its own crop box. */
document.querySelectorAll(".specimen").forEach((fig) => {
  const box = fig.querySelector(".spec-box");
  const word = fig.querySelector(".spec-word");
  if (!box || !word) return;
  addFitter(() => {
    const available = contentWidth(box);
    if (available <= 0) return;
    const prev = word.style.fontSize;
    word.style.fontSize = `${PROBE}px`;
    const natural = textWidth(word);
    if (natural > 0) word.style.fontSize = `${((PROBE * available) / natural).toFixed(2)}px`;
    else word.style.fontSize = prev;
  });
});

/* CTA word: whichever of DOWNLOAD / INSTALL is showing fills the band's inner width. */
const ctaLink = document.querySelector(".cta-link");
const ctaWord = document.querySelector(".cta-word");
if (ctaLink && ctaWord) {
  addFitter(() => {
    const spans = [...ctaWord.children];
    const active = spans.find((span) => getComputedStyle(span).display !== "none");
    const available = contentWidth(ctaLink);
    if (!active || available <= 0) return;
    const prev = ctaWord.style.fontSize;
    ctaWord.style.fontSize = `${PROBE}px`;
    const natural = textWidth(active);
    if (natural > 0) ctaWord.style.fontSize = `${((PROBE * available) / natural).toFixed(2)}px`;
    else ctaWord.style.fontSize = prev;
  });
}

/* Footer wordmark: OPENDRIP fills the content width of the footer wrap. */
const footMark = document.querySelector(".foot-mark");
const footWord = document.querySelector(".foot-word");
if (footMark && footWord) {
  addFitter(() => {
    const available = contentWidth(footMark);
    if (available <= 0) return;
    const prev = footWord.style.fontSize;
    footWord.style.fontSize = `${PROBE}px`;
    const natural = textWidth(footWord);
    if (natural > 0) footWord.style.fontSize = `${((PROBE * available) / natural).toFixed(2)}px`;
    else footWord.style.fontSize = prev;
  });
}

/* Refit once the fonts have loaded and whenever the window changes width. */
const fitAll = () => fitters.forEach((fit) => fit());
let sceneRefresh = () => {};
if (document.fonts && document.fonts.ready) {
  document.fonts.ready.then(() => {
    fitAll();
    sceneRefresh();
  });
}

/* ------------------------------ scroll scenes ---------------------------- */
/* Native scroll only. Each scene is a tall section with a sticky stage; one rAF loop reads the
   scroll position and writes transform/opacity on its parts. Wide screens with motion allowed
   get .is-live; phones, tablets, reduced motion and no-JS keep the finished composition (.is-rest). */

const sceneSections = [...document.querySelectorAll(".scene[data-scene]")];
const sceneInstances = [];

if (sceneSections.length) {
  const liveQuery = window.matchMedia("(min-width: 1100px) and (prefers-reduced-motion: no-preference)");

  /* Scene A — a sideways reel of five moments from one drip. */
  const buildReel = (section) => {
    const vp = section.querySelector(".reel-viewport");
    const track = section.querySelector(".reel-track");
    const cards = [...section.querySelectorAll(".reel-card")];
    const bar = section.querySelector(".reel-bar span");
    const stage = section.querySelector("[data-reel-stage]");
    const labels = cards.map((card) => {
      const cap = card.querySelector(".reel-cap");
      return cap ? cap.textContent.replace(/\s+/g, " ").trim() : "";
    });
    const GAP = 48;
    let geom = null;
    let lastIndex = -1;

    const measure = () => {
      geom = null;
      if (!vp || !cards.length) return;
      const segment = vp.clientWidth;
      const cardWidth = cards[0].offsetWidth;
      if (segment > 0 && cardWidth > 0) geom = { segment, cardWidth };
    };

    const update = (p) => {
      if (!geom) measure();
      if (!geom) return;
      const { segment, cardWidth } = geom;
      const last = cards.length - 1;
      const focus = p * last;
      const x = segment / 2 - (focus * (cardWidth + GAP) + cardWidth / 2);
      if (track) track.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;
      cards.forEach((card, i) => {
        const depth = Math.min(1.5, Math.abs(i - focus)) / 1.5;
        const lift = 14 * depth;
        const scale = 1 - 0.07 * depth;
        const opacity = 1 - 0.36 * depth;
        card.style.transform = `translate3d(0, ${lift.toFixed(2)}px, 0) scale(${scale.toFixed(4)})`;
        card.style.opacity = opacity.toFixed(3);
      });
      if (bar) bar.style.transform = `scaleX(${p.toFixed(4)})`;
      const index = Math.round(focus);
      if (index !== lastIndex) {
        lastIndex = index;
        if (stage && labels[index]) stage.textContent = labels[index];
      }
    };

    const clear = () => {
      if (track) track.style.transform = "";
      cards.forEach((card) => {
        card.style.transform = "";
        card.style.opacity = "";
      });
      if (bar) bar.style.transform = "";
      lastIndex = -1;
      geom = null;
    };

    return { update, clear, measure };
  };

  /* Scene B — layered type: the browser is closed and the writing carries on. */
  const buildStill = (section) => {
    const ghost = section.querySelector(".still-ghost");
    const midSpans = [...section.querySelectorAll(".still-mid span")];
    const fore = section.querySelector(".still-fore");
    const side = section.querySelector(".still-side");

    const update = (p) => {
      if (ghost) {
        ghost.style.transform = `translate3d(${mix(0, -1.2, p).toFixed(3)}vw, ${mix(-10, 10, p).toFixed(2)}px, 0)`;
      }
      midSpans.forEach((span, i) => {
        const t = seg(p, i * 0.08, 0.84 + i * 0.08);
        const dir = i % 2 === 0 ? 1 : -1;
        const x = dir * mix(-4, -16, t);
        const y = mix(16 - i * 4, -12 + i * 2, t);
        span.style.transform = `translate3d(${x.toFixed(2)}px, ${y.toFixed(2)}px, 0)`;
        span.style.opacity = mix(0.55, 1, t).toFixed(3);
      });
      if (fore) {
        fore.style.transform = `translate3d(${mix(0, 18, p).toFixed(2)}px, ${mix(26, -10, p).toFixed(2)}px, 0)`;
      }
      if (side) {
        side.style.transform = `translate3d(0, ${mix(24, -18, p).toFixed(2)}px, 0)`;
      }
    };

    const clear = () => {
      [ghost, ...midSpans, fore, side].forEach((el) => {
        if (!el) return;
        el.style.transform = "";
        el.style.opacity = "";
      });
    };

    return { update, clear, measure() {} };
  };

  const builders = { reel: buildReel, still: buildStill };
  sceneSections.forEach((section) => {
    const build = builders[section.dataset.scene];
    if (!build) return;
    const inst = build(section);
    inst.section = section;
    inst.lastP = null;
    sceneInstances.push(inst);
  });

  let sceneTicking = false;
  const renderScenes = () => {
    sceneTicking = false;
    const vh = window.innerHeight;
    sceneInstances.forEach((inst) => {
      if (!inst.section.classList.contains("is-live")) return;
      const rect = inst.section.getBoundingClientRect();
      const span = rect.height - vh;
      const p = span > 0 ? clamp01(-rect.top / span) : 0;
      if (inst.lastP === null || Math.abs(p - inst.lastP) > 0.0002) {
        inst.lastP = p;
        inst.update(p);
      }
    });
  };

  const queueScenes = () => {
    if (sceneTicking) return;
    sceneTicking = true;
    requestAnimationFrame(renderScenes);
  };

  const applySceneMode = () => {
    const live = liveQuery.matches;
    sceneInstances.forEach((inst) => {
      inst.section.classList.toggle("is-live", live);
      inst.section.classList.toggle("is-rest", !live);
      inst.lastP = null;
      inst.measure();
      if (!live) inst.clear();
    });
    if (live) queueScenes();
  };

  window.addEventListener("scroll", queueScenes, { passive: true });
  window.addEventListener("resize", () => {
    sceneInstances.forEach((inst) => inst.measure());
    queueScenes();
  }, { passive: true });
  if (typeof liveQuery.addEventListener === "function") liveQuery.addEventListener("change", applySceneMode);
  else if (typeof liveQuery.addListener === "function") liveQuery.addListener(applySceneMode);

  applySceneMode();

  /* Called after fonts load: card sizes can settle once the display face swaps in. */
  sceneRefresh = () => {
    sceneInstances.forEach((inst) => inst.measure());
    queueScenes();
  };
}

/* -------------------------- resize: refit type -------------------------- */

let fitFrame = 0;
const queueFit = () => {
  if (fitFrame) return;
  fitFrame = requestAnimationFrame(() => {
    fitFrame = 0;
    fitAll();
  });
};
window.addEventListener("resize", queueFit, { passive: true });

/* ------------------------------ scroll reveals -------------------------- */

if (!prefersReduced() && "IntersectionObserver" in window) {
  const revealTargets = [];
  const addReveal = (el, delay = 0) => {
    if (!el) return;
    el.classList.add("rv");
    if (delay) el.classList.add(`rv-d${delay}`);
    revealTargets.push(el);
  };

  document.querySelectorAll(".showcase-top > *").forEach((el) => addReveal(el));
  document.querySelectorAll(".specimen").forEach((el, i) => addReveal(el, i + 1));
  document.querySelectorAll(".how-step").forEach((el, i) => addReveal(el, i + 1));
  addReveal(document.querySelector(".faq-cols"));

  if (revealTargets.length) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px 6% 0px", threshold: 0.04 }
    );
    revealTargets.forEach((el) => io.observe(el));
  }
}
