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

/* ------------------------------ scroll reveals -------------------------- */

const revealItems = [];
const addReveal = (el, delay = 0) => {
  if (!el) return;
  el.classList.add("reveal");
  if (delay) el.style.setProperty("--reveal-delay", `${delay}ms`);
  revealItems.push(el);
};

const tileDelays = [0, 40, 80, 120, 60, 20, 100, 140];
document.querySelectorAll(".board .tile").forEach((el, i) => addReveal(el, tileDelays[i] || 0));
document.querySelectorAll(".faq-item").forEach((el, i) => addReveal(el, Math.min(i * 30, 90)));
addReveal(document.querySelector(".faq-head"), 0);
addReveal(document.querySelector(".cta-copy"), 0);
addReveal(document.querySelector(".cta-demo"), 70);
document.querySelectorAll(".foot-col").forEach((el, i) => addReveal(el, i * 35));
addReveal(document.querySelector(".foot-contact"), 80);
addReveal(document.querySelector(".foot-bottom"), 40);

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
