/* OpenDrip marketing site: progressive enhancement only.
   Every section works without JS; this adds the live touches. */

"use strict";

const root = document.documentElement;
root.classList.add("js");

const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
const prefersReduced = () => reduceMotion.matches;

/* ------------------------- reveal the app links ------------------------- */
/* Only show "Open the app" when the page is actually served by OpenDrip.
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

/* ---------------------------- showcase tabs ----------------------------- */

const showFrame = document.querySelector(".show-frame");
if (showFrame) {
  const tabs = [...showFrame.querySelectorAll(".show-tab")];
  const panels = [...showFrame.querySelectorAll(".show-panel")];
  const fact = document.getElementById("show-fact");
  let current = -1;

  const select = (index, { focus = false, animate = true } = {}) => {
    if (!tabs.length) return;
    const next = ((index % tabs.length) + tabs.length) % tabs.length;
    const changed = next !== current;
    current = next;
    const tab = tabs[next];

    tabs.forEach((item, i) => {
      const on = i === next;
      item.classList.toggle("is-active", on);
      item.setAttribute("aria-selected", on ? "true" : "false");
      item.tabIndex = on ? 0 : -1;
      if (on && focus) item.focus();
    });

    const key = tab.dataset.show;
    const active = document.getElementById(`show-panel-${key}`);
    panels.forEach((panel) => { panel.hidden = panel !== active; });

    const theme = tab.dataset.theme || "blue";
    if (showFrame.dataset.theme !== theme) showFrame.dataset.theme = theme;
    if (fact && tab.dataset.fact) fact.textContent = tab.dataset.fact;

    if (changed && animate && active && !prefersReduced() && typeof active.animate === "function") {
      active.animate(
        [
          { opacity: 0, transform: "translateY(12px)" },
          { opacity: 1, transform: "translateY(0)" },
        ],
        { duration: 380, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
      );
    }
  };

  tabs.forEach((tab, i) => {
    tab.addEventListener("click", () => {
      if (i === current) return;
      select(i);
    });
    tab.addEventListener("keydown", (event) => {
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = i + 1;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = i - 1;
      else if (event.key === "Home") next = 0;
      else if (event.key === "End") next = tabs.length - 1;
      if (next === null) return;
      event.preventDefault();
      select(next, { focus: true });
    });
  });

  const initial = Math.max(0, tabs.findIndex((tab) => tab.getAttribute("aria-selected") === "true"));
  select(initial, { animate: false });
}

/* ---------------------------- how it works ------------------------------ */

const howSection = document.getElementById("how");
if (howSection) {
  const range = document.getElementById("how-range");
  const fill = document.getElementById("how-fill");
  const frags = [...howSection.querySelectorAll(".stage-frag")];
  const names = [...howSection.querySelectorAll("[data-stage-btn]")];
  const line1 = document.getElementById("stage-line-1");
  const line2 = document.getElementById("stage-line-2");

  const STAGES = [
    { line1: "First, paste", line2: "your draft.", valueText: "First, paste your draft." },
    { line1: "Pick the pace,", line2: "then let it go.", valueText: "Pick the pace, then let it go." },
    { line1: "Choose where", line2: "it lands.", valueText: "Choose where it lands." },
    { line1: "Watch it drip", line2: "in, line by line.", valueText: "Watch it drip in, line by line." },
  ];
  let stage = -1;

  const setStage = (value, animate = true) => {
    const last = STAGES.length - 1;
    const next = Math.max(0, Math.min(last, Math.round(Number(value) || 0)));
    const changed = next !== stage;
    stage = next;
    const info = STAGES[next];

    if (range) {
      if (range.value !== String(next)) range.value = String(next);
      range.setAttribute("aria-valuetext", info.valueText);
    }
    if (fill) fill.style.width = `${(next / last) * 100}%`;

    frags.forEach((frag) => {
      const on = Number(frag.dataset.stage) === next;
      frag.hidden = !on;
      if (on && changed && animate && !prefersReduced() && typeof frag.animate === "function") {
        frag.animate(
          [
            { opacity: 0, transform: "translateY(14px)" },
            { opacity: 1, transform: "translateY(0)" },
          ],
          { duration: 360, easing: "cubic-bezier(0.16, 1, 0.3, 1)" }
        );
      }
    });

    names.forEach((btn) => {
      const on = Number(btn.dataset.stageBtn) === next;
      if (on) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute("aria-current");
    });

    if (changed && line1 && line2) {
      line1.textContent = info.line1;
      line2.textContent = info.line2;
      if (animate && !prefersReduced()) {
        [line1, line2].forEach((line, i) => {
          if (typeof line.animate !== "function") return;
          line.animate(
            [
              { opacity: 0, transform: "translateY(0.38em)" },
              { opacity: 1, transform: "translateY(0)" },
            ],
            { duration: 340, delay: i * 60, easing: "cubic-bezier(0.16, 1, 0.3, 1)", fill: "backwards" }
          );
        });
      }
    }
  };

  names.forEach((btn, i) => {
    btn.addEventListener("click", () => setStage(i));
  });
  if (range) {
    range.addEventListener("input", () => setStage(Number(range.value)));
  }
  setStage(0, false);
}

/* ------------------------------- FAQ ------------------------------------ */
/* <details name="faq"> is exclusive on its own; this is the fallback. */

const faqItems = [...document.querySelectorAll(".faq-item")];
faqItems.forEach((item) => {
  item.addEventListener("toggle", () => {
    if (!item.open) return;
    faqItems.forEach((other) => {
      if (other !== item && other.open) other.open = false;
    });
  });
});

/* --------------------------- live mini-drip ----------------------------- */

const demo = document.getElementById("demo");
if (demo) {
  const titleInput = document.getElementById("demo-title-input");
  const segBtns = [...demo.querySelectorAll(".demo-seg-btn")];
  const destNote = document.getElementById("demo-dest-note");
  const startBtn = document.getElementById("demo-start");
  const startText = document.getElementById("demo-start-text");
  const live = document.getElementById("demo-live");
  const paperTitle = document.getElementById("demo-paper-title");
  const paperText = document.getElementById("demo-paper-text");
  const stateText = document.getElementById("demo-state-text");
  const stateWrap = demo.querySelector(".demo-state");
  const countEl = document.getElementById("demo-count");
  const barFill = document.getElementById("demo-bar-fill");

  const NOTES = {
    local: "Zero setup. Stored in the SQLite file on your machine.",
    google: "Writes to your Google Drive through your own Google Cloud project.",
  };

  const setDest = (value, focus = false) => {
    const dest = value === "google" ? "google" : "local";
    segBtns.forEach((btn) => {
      const on = btn.dataset.dest === dest;
      btn.classList.toggle("is-on", on);
      btn.setAttribute("aria-checked", on ? "true" : "false");
      btn.tabIndex = on ? 0 : -1;
      if (on && focus) btn.focus();
    });
    if (destNote) destNote.textContent = NOTES[dest];
  };

  segBtns.forEach((btn, i) => {
    btn.addEventListener("click", () => setDest(btn.dataset.dest));
    btn.addEventListener("keydown", (event) => {
      let next = null;
      if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (i + 1) % segBtns.length;
      else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (i - 1 + segBtns.length) % segBtns.length;
      if (next === null) return;
      event.preventDefault();
      setDest(segBtns[next].dataset.dest, true);
    });
  });

  const WORDS = ["Some", "of", "the", "best", "writing", "on", "the", "internet", "was", "made", "slowly."];
  const FINAL = WORDS.join(" ");
  const TYPO_INDEX = 2; /* the third word: "the" */
  const TYPO_TEXT = "teh";

  const buildSteps = () => {
    const steps = [];
    let count = 0;
    WORDS.forEach((word, wi) => {
      const space = wi > 0;
      if (wi === TYPO_INDEX) {
        if (space) steps.push({ ch: " " });
        for (const ch of TYPO_TEXT) steps.push({ ch });
        steps.push({ pause: 360 });
        for (let k = 0; k < TYPO_TEXT.length; k++) steps.push({ back: true });
        steps.push({ pause: 150 });
        for (const ch of word) steps.push({ ch });
      } else {
        if (space) steps.push({ ch: " " });
        for (const ch of word) steps.push({ ch });
      }
      count += 1;
      steps.push({ word: count });
      if (wi < WORDS.length - 1) steps.push({ pause: 100 });
    });
    return steps;
  };

  let timer = 0;
  let runId = 0;
  let running = false;

  const clearRun = () => {
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    runId += 1;
  };

  const setCount = (n) => {
    if (countEl) countEl.textContent = `${n} / ${WORDS.length} words`;
  };
  const setBar = (pct) => {
    if (barFill) barFill.style.width = `${pct}%`;
  };

  const finish = () => {
    running = false;
    if (timer) {
      clearTimeout(timer);
      timer = 0;
    }
    if (paperText) paperText.textContent = FINAL;
    setCount(WORDS.length);
    setBar(100);
    if (stateText) stateText.textContent = "Complete";
    if (stateWrap) {
      stateWrap.classList.remove("is-live");
      stateWrap.classList.add("is-done");
    }
    if (live) live.classList.add("is-done");
    if (startBtn) startBtn.disabled = false;
    if (startText) startText.textContent = "Drip again";
  };

  const startDemo = () => {
    if (running) return;
    running = true;
    clearRun();
    const myRun = runId;

    const title = (titleInput && titleInput.value.trim()) || "Untitled drip";
    if (paperTitle) paperTitle.textContent = title;
    if (paperText) paperText.textContent = "";
    if (live) {
      live.hidden = false;
      live.classList.remove("is-done");
    }
    if (stateWrap) {
      stateWrap.classList.add("is-live");
      stateWrap.classList.remove("is-done");
    }
    if (stateText) stateText.textContent = "Dripping";
    if (startBtn) startBtn.disabled = true;
    if (startText) startText.textContent = "Dripping…";
    setCount(0);
    setBar(0);

    if (prefersReduced()) {
      finish();
      return;
    }

    const steps = buildSteps();
    let output = "";
    let idx = 0;

    const tick = () => {
      if (myRun !== runId) return;
      if (idx >= steps.length) {
        finish();
        return;
      }
      const step = steps[idx++];
      if (step.ch !== undefined) {
        output += step.ch;
        if (paperText) paperText.textContent = output;
        timer = setTimeout(tick, step.ch === " " ? 26 : 42);
      } else if (step.back) {
        output = output.slice(0, -1);
        if (paperText) paperText.textContent = output;
        timer = setTimeout(tick, 64);
      } else if (step.pause !== undefined) {
        timer = setTimeout(tick, step.pause);
      } else if (step.word !== undefined) {
        setCount(step.word);
        setBar((step.word / WORDS.length) * 100);
        timer = setTimeout(tick, 0);
      } else {
        timer = setTimeout(tick, 0);
      }
    };
    tick();
  };

  if (startBtn) startBtn.addEventListener("click", startDemo);
  window.addEventListener("pagehide", () => {
    clearRun();
    running = false;
  });
}

/* ----------------------------- scroll scenes ---------------------------- */
/* Native scroll only. Each scene is a tall section with a sticky stage; a rAF handler reads the
   section's progress and writes transform/opacity on its parts. Wide screens with motion allowed
   get .is-live; phones, reduced motion and no-JS keep the finished composition (.is-rest). */

const sceneSections = [...document.querySelectorAll(".scene")];
if (sceneSections.length) {
  const liveQuery = window.matchMedia("(min-width: 1100px) and (prefers-reduced-motion: no-preference)");
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  const lin = (t) => t;
  const easeOut = (t) => 1 - Math.pow(1 - t, 3);
  const easeIn = (t) => t * t;
  const seg = (p, a, b, fn) => (fn || easeOut)(clamp01((p - a) / (b - a)));
  const mix = (a, b, t) => a + (b - a) * t;

  const tracker = () => {
    const els = new Set();
    return {
      fade(el, opacity, transform) {
        if (!el) return;
        els.add(el);
        const o = clamp01(opacity);
        const os = o.toFixed(3);
        if (el.style.opacity !== os) el.style.opacity = os;
        if (transform !== undefined && el.style.transform !== transform) el.style.transform = transform;
      },
      put(el, opacity, transform) {
        if (!el) return;
        this.fade(el, opacity, transform);
        const vis = clamp01(opacity) <= 0.001 ? "hidden" : "visible";
        if (el.style.visibility !== vis) el.style.visibility = vis;
      },
      clear() {
        els.forEach((el) => {
          el.style.opacity = "";
          el.style.transform = "";
          el.style.visibility = "";
        });
      },
    };
  };

  /* Scene A — the draft unfolds from the droplet, words land, one typo is fixed. */
  const buildLand = (section) => {
    const st = tracker();
    const words = [...section.querySelectorAll(".land-word")];
    const paper = section.querySelector(".land-paper");
    const drop = section.querySelector(".land-drop");
    const bar = section.querySelector(".land-bar span");
    const typoWord = section.querySelector(".land-word--typo");
    const lwTypo = section.querySelector(".lw-typo");
    const lwFix = section.querySelector(".lw-fix");
    const states = {
      draft: section.querySelector(".land-state--draft"),
      fix: section.querySelector(".land-state--fix"),
      done: section.querySelector(".land-state--done"),
    };
    const beats = [...section.querySelectorAll(".land-beats li")];
    const beatTimes = [[0.12, 0.26], [0.46, 0.56], [0.79, 0.87]];

    const update = (p) => {
      /* 0–0.20: the paper swings flat and grows; the droplet recedes behind it */
      const u = seg(p, 0, 0.2);
      st.fade(paper, 1, `translate3d(0, ${mix(42, 0, u).toFixed(2)}px, 0) rotateX(${mix(24, 0, u).toFixed(2)}deg) scale(${mix(0.72, 1, u).toFixed(4)})`);
      const d = seg(p, 0, 0.26);
      st.fade(drop, mix(0.9, 0.16, d), `translate3d(0, -50%, 0) scale(${mix(1.08, 0.9, d).toFixed(4)})`);

      /* 0.13–0.79: 22 words land in bursts; word 11 arrives as "teh" */
      words.forEach((word, k) => {
        let start;
        let end;
        if (k <= 11) {
          start = 0.13 + k * 0.026;
          end = start + 0.045;
        } else {
          start = 0.53 + (k - 12) * 0.024;
          end = start + 0.045;
        }
        const w = seg(p, start, end);
        st.put(word, w, `translate3d(0, ${mix(0.55, 0, w).toFixed(3)}em, 0)`);
      });

      /* 0.46–0.52: "teh" lifts out, "the" lands in its place */
      const out = seg(p, 0.46, 0.487, easeIn);
      const inn = seg(p, 0.49, 0.522);
      st.put(lwTypo, 1 - out, `translate3d(0, ${(-out * 0.55).toFixed(3)}em, 0)`);
      st.put(lwFix, inn, `translate3d(0, ${mix(0.55, 0, inn).toFixed(3)}em, 0)`);

      /* progress strip, 1:1 with the words landing */
      const barScale = seg(p, 0.13, 0.8, lin);
      st.fade(bar, 1, `scaleX(${barScale.toFixed(4)})`);

      /* status chip: Drafting → Fixed a typo → Complete */
      const toFix = seg(p, 0.445, 0.465);
      const toDone = seg(p, 0.79, 0.81);
      st.put(states.draft, 1 - toFix);
      st.put(states.fix, toFix * (1 - toDone));
      st.put(states.done, toDone);

      /* 0.12–0.42: the three beats in the left column light up as they happen */
      beats.forEach((beat, i) => {
        const lit = seg(p, beatTimes[i][0], beatTimes[i][1]);
        st.fade(beat, 0.42 + 0.58 * lit);
      });
    };

    const clear = () => st.clear();
    return { update, clear };
  };

  /* Scene B — the sentence is written word by word, one typo fixed, then unmade for the finale. */
  const buildSlowly = (section) => {
    const st = tracker();
    const drop = section.querySelector(".slowly-drop");
    const words = [...section.querySelectorAll(".sw")];
    const tops = words.map((w) => w.querySelector(".sw-top"));
    const typoWord = section.querySelector(".sw--typo");
    const typoTop = typoWord.querySelector(".sw-top");
    const typoLayer = typoWord.querySelector(".sw-typo");
    const finale = section.querySelector(".slowly-finale");
    const states = {
      draft: section.querySelector(".slow-state--draft"),
      fix: section.querySelector(".slow-state--fix"),
      done: section.querySelector(".slow-state--done"),
    };
    const countEl = section.querySelector("[data-slow-count]");
    let lastCount = -1;

    const windowFor = (n) => {
      if (n === 0) return [0.05, 0.095];
      if (n === 1) return [0.095, 0.14];
      if (n === 2) return [0.262, 0.302];
      if (n === 3) return [0.302, 0.346];
      const start = 0.346 + (n - 4) * 0.042;
      return [start, start + 0.046];
    };
    const settledAt = words.map((_, n) => windowFor(n)[1]);

    const update = (p) => {
      /* backdrop droplet drifts a little for depth */
      st.fade(drop, 1, `translate3d(0, ${mix(6, -6, p).toFixed(2)}%, 0) scale(${mix(1.03, 1, p).toFixed(4)})`);

      /* status line: Drafting · N of 11 words → Fixed a typo → Complete */
      const toFix = seg(p, 0.185, 0.205);
      const toDone = seg(p, 0.64, 0.66);
      const stOut = seg(p, 0.755, 0.78);
      st.put(states.draft, 1 - toFix);
      st.put(states.fix, toFix * (1 - toDone));
      st.put(states.done, toDone * (1 - stOut));

      let settled = 0;
      for (let n = 0; n < settledAt.length; n++) if (p >= settledAt[n]) settled += 1;
      if (settled !== lastCount) {
        lastCount = settled;
        if (countEl) countEl.textContent = `${settled} of ${words.length} words`;
      }

      for (let n = 0; n < words.length; n++) {
        if (n === 2) continue;
        const [a, b] = windowFor(n);
        const f = seg(p, a, b);
        st.fade(tops[n], f, `translate3d(0, ${mix(0.14, 0, f).toFixed(3)}em, 0)`);
      }

      /* word 2: "teh" lands, is struck out and lifts away before "the" settles in */
      const tIn = seg(p, 0.145, 0.19);
      const tOut = seg(p, 0.235, 0.262, easeIn);
      const tFix = seg(p, 0.262, 0.302);
      const showTypo = p >= 0.14 && p < 0.262;
      if (typoWord.classList.contains("is-typo") !== showTypo) typoWord.classList.toggle("is-typo", showTypo);
      st.put(typoLayer, tIn * (1 - tOut), `translate3d(0, ${(mix(0.14, 0, tIn) - tOut * 0.5).toFixed(3)}em, 0)`);
      st.fade(typoTop, tFix, `translate3d(0, ${mix(0.5, 0, tFix).toFixed(3)}em, 0)`);

      /* 0.755–0.885: the finished sentence is unmade, word by word */
      for (let n = 0; n < words.length; n++) {
        const start = 0.755 + n * 0.008;
        const u = seg(p, start, start + 0.05, easeIn);
        st.put(words[n], 1 - u, `translate3d(0, ${(-u * 0.12).toFixed(3)}em, 0) scale(${(1 - 0.08 * u).toFixed(4)})`);
      }

      /* 0.885–0.945: the finale is made in its place */
      const fin = seg(p, 0.885, 0.945);
      st.put(finale, fin, `translate3d(0, ${mix(26, 0, fin).toFixed(2)}px, 0)`);
    };

    const clear = () => {
      st.clear();
      typoWord.classList.remove("is-typo");
      lastCount = -1;
    };
    return { update, clear };
  };

  const sceneBuilders = { land: buildLand, slowly: buildSlowly };
  const sceneInstances = [];
  sceneSections.forEach((section) => {
    const build = sceneBuilders[section.dataset.scene];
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
      if (!live) inst.clear();
    });
    if (live) queueScenes();
  };

  window.addEventListener("scroll", queueScenes, { passive: true });
  window.addEventListener("resize", applySceneMode, { passive: true });
  if (typeof liveQuery.addEventListener === "function") liveQuery.addEventListener("change", applySceneMode);
  else if (typeof liveQuery.addListener === "function") liveQuery.addListener(applySceneMode);
  applySceneMode();
}

/* ------------------------------ scroll reveals -------------------------- */

const revealItems = [];
const addReveal = (el, delay = 0) => {
  if (!el) return;
  el.classList.add("reveal");
  if (delay) el.style.setProperty("--reveal-delay", `${delay}ms`);
  revealItems.push(el);
};

const tileDelays = [0, 60, 60, 120, 120, 180, 180, 240];
document.querySelectorAll(".board .tile").forEach((el, i) => addReveal(el, tileDelays[i] || 0));
document.querySelectorAll(".faq-item").forEach((el, i) => addReveal(el, Math.min(i * 60, 300)));
addReveal(document.querySelector(".faq-head"), 0);
addReveal(document.querySelector(".cta-copy"), 0);
addReveal(document.querySelector(".cta-demo"), 80);
document.querySelectorAll(".foot-col").forEach((el, i) => addReveal(el, Math.min(i * 60, 240)));
addReveal(document.querySelector(".foot-contact"), 60);
addReveal(document.querySelector(".foot-bottom"), 60);

if (revealItems.length) {
  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          entry.target.classList.add("is-in");
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "0px 0px -3% 0px", threshold: 0.05 }
    );
    revealItems.forEach((el) => io.observe(el));
  } else {
    revealItems.forEach((el) => el.classList.add("is-in"));
  }
}
