/* OpenDrip marketing site: progressive enhancement only.
   Every section reads without JS; this adds the live touches. */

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
    document.dispatchEvent(new CustomEvent("showcase:select", { detail: { key } }));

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

/* ------------------------ scrubbable timelapse -------------------------- */
/* The "Scrub the timelapse" tab is a working miniature: drag or arrow through the timeline,
   play it back, or jump to the live edge. The paper preview follows word by word. */

const tlRoot = document.querySelector("[data-tl]");
if (tlRoot) {
  const panel = tlRoot.closest(".show-panel");
  const scrub = document.getElementById("tl-scrub");
  const playBtn = document.getElementById("tl-play");
  const jumpBtn = document.getElementById("tl-jump");
  const posEl = document.getElementById("tl-pos");
  const statusEl = document.getElementById("tl-status");
  const statusText = statusEl ? statusEl.querySelector("[data-tl-status]") : null;
  const live = [...document.querySelectorAll("[data-tl-para]")];
  const ghost = panel ? panel.querySelector(".sp-paper-ghost") : null;
  const source = ghost
    ? [...ghost.querySelectorAll(".sp-paper-text")].map((p) => p.textContent.trim().split(/\s+/))
    : live.map((p) => p.textContent.trim().split(/\s+/));
  const sampleWords = source.reduce((sum, words) => sum + words.length, 0);
  const TOTAL_WORDS = 672;
  const START_MIN = 9 * 60;
  const TOTAL_MIN = 57 * 60 + 40; /* Day 1 09:00 → Day 3 18:40 */
  const DURATION = 6200;

  let value = scrub ? Number(scrub.value) || 0 : 44;
  let frame = 0;
  let playing = false;
  const caret = document.createElement("span");
  caret.className = "sp-caret";
  caret.setAttribute("aria-hidden", "true");
  const pad = (n) => String(n).padStart(2, "0"); /* taste-skill-ignore — a clock */

  const stamp = () => {
    const mins = Math.round(START_MIN + (TOTAL_MIN * value) / 100);
    const day = Math.floor(mins / 1440) + 1;
    const rem = mins % 1440;
    return `Day ${day} · ${pad(Math.floor(rem / 60))}:${pad(rem % 60)}`;
  };

  const syncPlayLabel = () => {
    if (!playBtn) return;
    const label = playing ? "Pause timelapse" : value >= 100 ? "Replay timelapse from start" : "Play timelapse";
    playBtn.setAttribute("aria-label", label);
  };

  const setPlaying = (on) => {
    playing = on;
    if (playBtn) playBtn.classList.toggle("is-playing", on);
    syncPlayLabel();
  };

  const render = () => {
    const pct = Math.round(value);
    const atLive = pct >= 100;
    const words = Math.round((TOTAL_WORDS * value) / 100);
    tlRoot.style.setProperty("--tl-p", `${value.toFixed(2)}%`);
    if (scrub) {
      scrub.value = String(pct);
      scrub.setAttribute("aria-valuetext", `${stamp()}, ${pct}% — ${words} of ${TOTAL_WORDS} words`);
    }
    if (posEl) posEl.textContent = stamp();
    if (statusEl) statusEl.classList.toggle("is-live", atLive);
    if (statusText) statusText.textContent = atLive ? "At live edge" : "Viewing history";
    if (jumpBtn) jumpBtn.disabled = atLive;

    let remaining = Math.round((sampleWords * value) / 100);
    live.forEach((p, i) => {
      const wordsInPara = source[i] || [];
      const take = Math.max(0, Math.min(wordsInPara.length, remaining));
      remaining -= take;
      p.textContent = wordsInPara.slice(0, take).join(" ");
      p.hidden = take === 0;
    });
    if (!atLive) {
      const lastVisible = [...live].reverse().find((p) => !p.hidden);
      if (lastVisible) lastVisible.append(caret);
    }
    if (!playing) syncPlayLabel();
  };

  const stop = () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (playing) setPlaying(false);
    syncPlayLabel();
  };

  const setValue = (next) => {
    value = Math.max(0, Math.min(100, Number(next) || 0));
    render();
  };

  const tick = (from, started, span) => {
    const t = Math.min(1, (performance.now() - started) / span);
    setValue(from + (100 - from) * t);
    if (t < 1 && playing) {
      frame = requestAnimationFrame(() => tick(from, started, span));
    } else {
      frame = 0;
      setPlaying(false);
      syncPlayLabel();
    }
  };

  const play = () => {
    if (prefersReduced()) {
      stop();
      setValue(100);
      return;
    }
    if (value >= 100) setValue(0);
    stop();
    setPlaying(true);
    const from = value;
    const started = performance.now();
    const span = Math.max(160, (DURATION * (100 - from)) / 100);
    frame = requestAnimationFrame(() => tick(from, started, span));
  };

  if (scrub) {
    scrub.addEventListener("input", () => {
      stop();
      setValue(Number(scrub.value));
    });
  }
  if (playBtn) {
    playBtn.addEventListener("click", () => {
      if (playing) stop();
      else play();
    });
  }
  if (jumpBtn) {
    jumpBtn.addEventListener("click", () => {
      stop();
      setValue(100);
      if (playBtn) playBtn.focus({ preventScroll: true });
    });
  }
  document.addEventListener("showcase:select", (event) => {
    if (!event.detail || event.detail.key !== "timelapse") stop();
  });
  window.addEventListener("pagehide", stop);
  setValue(value);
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
  if (titleInput) {
    titleInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing || running) return;
      event.preventDefault();
      startDemo();
    });
  }
  window.addEventListener("pagehide", () => {
    if (!running) return;
    clearRun();
    running = false;
    if (startBtn) startBtn.disabled = false;
    if (startText) startText.textContent = "Start dripping";
    if (stateWrap) stateWrap.classList.remove("is-live");
    if (stateText) stateText.textContent = "Paused";
  });
}

/* ------------------------- active section nav --------------------------- */
/* Mark the nav link for the section crossing the upper-middle of the viewport. */

const navLinks = [...document.querySelectorAll('.site-nav a[href^="#"]')];
if (navLinks.length && "IntersectionObserver" in window) {
  const targets = navLinks
    .map((link) => ({ link, section: document.querySelector(link.getAttribute("href")) }))
    .filter((item) => item.section);
  const inBand = new Set();
  const syncNav = () => {
    const current = targets.find((item) => inBand.has(item.section));
    targets.forEach(({ link, section }) => {
      if (current && section === current.section) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  };
  const navObserver = new IntersectionObserver((entries) => {
    entries.forEach((entry) => {
      if (entry.isIntersecting) inBand.add(entry.target);
      else inBand.delete(entry.target);
    });
    syncNav();
  }, { rootMargin: "-25% 0px -65% 0px", threshold: 0 });
  targets.forEach(({ section }) => navObserver.observe(section));
}

/* ----------------------------- scroll scenes ---------------------------- */
/* Native scroll only. Each scene is a tall section with a sticky stage; a rAF handler reads the
   section's progress and writes transform/opacity/stroke on its parts. Wide screens with motion
   allowed get .is-live; phones, reduced motion and no-JS keep the finished composition (.is-rest). */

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

  /* Scene 1 — one hour of a drip: the path draws, the rider moves, the page is written,
     one typo is made and repaired. */
  const buildCorridor = (section) => {
    const st = tracker();
    const path = section.querySelector(".corridor-ink");
    const nodes = [...section.querySelectorAll(".corridor-node")];
    const rider = section.querySelector(".corridor-rider");
    const words = [...section.querySelectorAll(".cor-word")];
    const typoWord = section.querySelector(".cor-word--typo");
    const cwTypo = section.querySelector(".cw-typo");
    const cwFix = section.querySelector(".cw-fix");
    const bar = section.querySelector(".cor-bar span");
    const log = [...section.querySelectorAll(".corridor-log li")];
    const states = {
      draft: section.querySelector(".cor-state--draft"),
      fix: section.querySelector(".cor-state--fix"),
      done: section.querySelector(".cor-state--done"),
    };
    const clock = section.querySelector("[data-cor-clock]");
    const countEl = section.querySelector("[data-cor-count]");
    const total = words.length;
    const startMin = 9 * 60;
    const endMin = 10 * 60;
    let lastMinute = -1;
    let lastCount = -1;

    const length = path.getTotalLength();
    const pointAt = (f) => path.getPointAtLength(length * clamp01(f));
    const placeRider = (f) => {
      const pt = pointAt(f);
      rider.setAttribute("transform", `translate(${pt.x.toFixed(2)} ${pt.y.toFixed(2)})`);
    };
    const placeNodes = () => {
      nodes.forEach((node) => {
        const pt = pointAt(Number(node.dataset.at));
        node.setAttribute("transform", `translate(${pt.x.toFixed(2)} ${pt.y.toFixed(2)})`);
      });
    };
    placeNodes();
    placeRider(1);

    const wordWindow = (k) => {
      if (k === 0) return [0.05, 0.09];
      if (k === 1) return [0.09, 0.13];
      if (k === 2) return [0.29, 0.335];
      if (k <= 10) {
        const start = 0.43 + (k - 3) * 0.021;
        return [start, start + 0.038];
      }
      const start = 0.575 + (k - 11) * 0.019;
      return [start, start + 0.036];
    };

    const update = (p) => {
      /* 0.05–0.93: the path inks itself and the rider rides it */
      const u = seg(p, 0.05, 0.93, lin);
      path.style.strokeDashoffset = String(1 - u);
      placeRider(u);
      nodes.forEach((node) => {
        node.classList.toggle("is-on", u >= Number(node.dataset.at) - 0.004);
      });

      /* words land in bursts; the third word arrives as "teh" */
      let settled = 0;
      words.forEach((word, k) => {
        if (k === 2) return;
        const [a, b] = wordWindow(k);
        const f = seg(p, a, b);
        st.put(word, f, `translate3d(0, ${mix(0.5, 0, f).toFixed(3)}em, 0)`);
        if (p >= b) settled += 1;
      });

      /* "teh" lifts out, "the" lands in its place */
      const tIn = seg(p, 0.29, 0.335);
      const tOut = seg(p, 0.335, 0.385, easeIn);
      const tFix = seg(p, 0.385, 0.43);
      st.put(cwTypo, tIn * (1 - tOut), `translate3d(0, ${(mix(0.5, 0, tIn) - tOut * 0.5).toFixed(3)}em, 0)`);
      st.put(cwFix, tFix, `translate3d(0, ${mix(0.5, 0, tFix).toFixed(3)}em, 0)`);
      if (p >= 0.43) settled += 1;

      if (settled !== lastCount) {
        lastCount = settled;
        if (countEl) countEl.textContent = String(settled);
      }

      const minute = Math.round(mix(startMin, endMin, u));
      if (minute !== lastMinute) {
        lastMinute = minute;
        if (clock) clock.textContent = `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`; /* taste-skill-ignore — a clock */
      }

      st.fade(bar, 1, `scaleX(${seg(p, 0.05, 0.84, lin).toFixed(4)})`);

      const toFix = seg(p, 0.32, 0.35);
      const toDone = seg(p, 0.84, 0.87);
      st.put(states.draft, 1 - toFix);
      st.put(states.fix, toFix * (1 - toDone));
      st.put(states.done, toDone);

      log.forEach((item) => {
        const on = p >= Number(item.dataset.at);
        if (item.classList.contains("is-on") !== on) item.classList.toggle("is-on", on);
        st.fade(item, on ? 1 : 0.36);
      });
    };

    const clear = () => {
      st.clear();
      path.style.strokeDashoffset = "";
      placeRider(1);
      nodes.forEach((node) => node.classList.remove("is-on"));
      log.forEach((item) => item.classList.remove("is-on"));
      lastMinute = -1;
      lastCount = -1;
    };
    return { update, clear };
  };

  /* Scene 2 — the sentence is written, one typo fixed, then it resolves into an edge-to-edge
     wordmark. The wordmark is measured to the container by fitText below. */
  const buildFinale = (section) => {
    const st = tracker();
    const drop = section.querySelector(".finale-drop");
    const quote = section.querySelector(".fin-quote");
    const words = [...section.querySelectorAll(".fin-word")];
    const tops = words.map((word) => word.querySelector(".fin-top"));
    const typoWord = section.querySelector(".fin-word--typo");
    const typoTop = typoWord.querySelector(".fin-top");
    const typoLayer = typoWord.querySelector(".fin-typo");
    const close = section.querySelector(".finale-close");
    const wordmark = section.querySelector(".finale-wordmark");
    const cta = section.querySelector(".finale-cta");
    const states = {
      draft: section.querySelector(".fin-state--draft"),
      fix: section.querySelector(".fin-state--fix"),
      done: section.querySelector(".fin-state--done"),
    };
    const countEl = section.querySelector("[data-fin-count]");
    let lastCount = -1;

    const windowFor = (n) => {
      if (n === 0) return [0.04, 0.085];
      if (n === 1) return [0.085, 0.13];
      if (n === 2) return [0.25, 0.295];
      if (n === 3) return [0.295, 0.34];
      const start = 0.34 + (n - 4) * 0.045;
      return [start, start + 0.05];
    };
    const settledAt = words.map((_, n) => windowFor(n)[1]);

    const update = (p) => {
      st.fade(drop, 1, `translate3d(0, ${mix(6, -6, p).toFixed(2)}%, 0) scale(${mix(1.03, 1, p).toFixed(4)})`);

      const toFix = seg(p, 0.185, 0.205);
      const toDone = seg(p, 0.60, 0.625);
      st.put(states.draft, 1 - toFix);
      st.put(states.fix, toFix * (1 - toDone));
      st.put(states.done, toDone);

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

      const tIn = seg(p, 0.145, 0.19);
      const tOut = seg(p, 0.235, 0.262, easeIn);
      const tFix = seg(p, 0.262, 0.302);
      const showTypo = p >= 0.14 && p < 0.262;
      if (typoWord.classList.contains("is-typo") !== showTypo) typoWord.classList.toggle("is-typo", showTypo);
      st.put(typoLayer, tIn * (1 - tOut), `translate3d(0, ${(mix(0.14, 0, tIn) - tOut * 0.5).toFixed(3)}em, 0)`);
      st.fade(typoTop, tFix, `translate3d(0, ${mix(0.5, 0, tFix).toFixed(3)}em, 0)`);

      /* the sentence lifts away, the wordmark is revealed from the baseline up */
      const out = seg(p, 0.62, 0.70, easeIn);
      st.put(quote, 1 - out, `translate3d(0, ${(-out * 30).toFixed(2)}px, 0)`);

      const reveal = seg(p, 0.66, 0.82);
      st.put(close, reveal > 0 ? 1 : 0, `translate3d(0, ${mix(24, 0, reveal).toFixed(2)}px, 0)`);
      if (wordmark) {
        const clip = reveal >= 0.999 ? "" : `inset(0 0 ${(100 - reveal * 100).toFixed(2)}% 0)`;
        if (wordmark.style.clipPath !== clip) wordmark.style.clipPath = clip;
      }

      const ctaIn = seg(p, 0.82, 0.92);
      st.put(cta, ctaIn, `translate3d(0, ${mix(16, 0, ctaIn).toFixed(2)}px, 0)`);
    };

    const clear = () => {
      st.clear();
      if (wordmark) wordmark.style.clipPath = "";
      typoWord.classList.remove("is-typo");
      lastCount = -1;
    };
    return { update, clear };
  };

  const sceneBuilders = { corridor: buildCorridor, finale: buildFinale };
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

/* --------------------------- measured wordmark -------------------------- */
/* Size the closing wordmark to the container by measurement, not by a vw guess. */

const fitText = (el) => {
  if (!el) return;
  const parent = el.parentElement;
  if (!parent) return;
  const PROBE = 100;
  const fit = () => {
    /* under reduced motion a global transition-duration !important rule would make the
       computed width lag one tick behind the probe size, so switch it off while measuring */
    const prevDuration = el.style.getPropertyValue("transition-duration");
    const prevPriority = el.style.getPropertyPriority("transition-duration");
    el.style.setProperty("transition-duration", "0s", "important");
    el.style.fontSize = `${PROBE}px`;
    void el.offsetWidth;
    const cs = getComputedStyle(parent);
    const available = parent.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const natural = el.offsetWidth;
    if (natural > 0 && available > 0) el.style.fontSize = `${(PROBE * available) / natural}px`;
    if (prevDuration) el.style.setProperty("transition-duration", prevDuration, prevPriority);
    else el.style.removeProperty("transition-duration");
  };
  fit();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
  if ("ResizeObserver" in window) {
    let lastWidth = parent.clientWidth;
    const ro = new ResizeObserver(() => {
      const w = parent.clientWidth;
      if (w !== lastWidth) {
        lastWidth = w;
        fit();
      }
    });
    ro.observe(parent);
  } else {
    window.addEventListener("resize", fit, { passive: true });
  }
};

fitText(document.querySelector(".finale-wordmark"));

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
addReveal(document.querySelector(".foot-brand"), 0);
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
