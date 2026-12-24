(function initOverlay() {
  const stage = document.querySelector("#stage");
  const cardTemplate = document.querySelector("#card-template");
  const canvas = document.querySelector("#effects");

  const MESSAGE_SIZES = [40, 36, 33, 30];
  const COMFORTABLE_LINES = 3;
  const MAX_LINES = 4;
  const STARTUP_LIMIT_MS = 1500;
  const RECONNECT_MS = 1000;

  // Frame geometry, in design pixels.
  const TAB_HEIGHT = 52;
  const STATUS_HEIGHT = 38;
  const CHAMFER = 22;
  const BRACE_GAP = 46;
  const CLOSED_BRACE_HEIGHT = 140; // a little less than the 3D braces when shut

  // A new request during a transition plays the rest of it this much faster.
  const HURRY_RATE = 3;

  const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
  const EASE_BACK = "cubic-bezier(0.34, 1.45, 0.5, 1)";

  // Cubic ease-in-out as overlay-effects.js computes it, so the window's edges and
  // the 3D braces travel together.
  const easeInOutCss = `linear(${Array.from({ length: 41 }, (_, index) => {
    const t = index / 40;
    return (t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2).toFixed(4);
  }).join(", ")})`;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // What the operator last asked for, versus what is on screen. Requests made
  // during a transition overwrite each other, so only the newest one is played.
  let wanted = null;
  let wantedRevision = 0;
  let playedRevision = 0;
  let playing = false;
  let current = null;
  let rate = 1;
  let pendingWait = null;
  let heardFromSocket = false;
  let reconnectTimer = null;

  // three.js is decoration: if it cannot load or run, `effects` stays null and
  // the overlay falls back to a plain HTML animation.
  let effects = null;
  const startup = Promise.race([
    Promise.allSettled([loadEffects(), document.fonts.load('700 40px "Vazir"', "سلام Aa")]),
    new Promise((resolve) => setTimeout(resolve, STARTUP_LIMIT_MS)),
  ]);

  fetch("/api/comments/current")
    .then((response) => response.json())
    .then((payload) => {
      if (payload.comment && !heardFromSocket) {
        request(payload.comment);
      }
    })
    .catch(() => {});

  connectWebSocket();

  function connectWebSocket() {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws`);

    socket.addEventListener("message", (event) => {
      const payload = JSON.parse(event.data);
      heardFromSocket = true;
      if (payload.type === "init" && payload.comment && !isWanted(payload.comment)) {
        request(payload.comment);
      }
      if (payload.type === "show") {
        request(payload.comment);
      }
      if (payload.type === "clear") {
        request(null);
      }
    });

    socket.addEventListener("close", scheduleReconnect);
    socket.addEventListener("error", scheduleReconnect);
  }

  function scheduleReconnect() {
    if (reconnectTimer) {
      return;
    }

    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connectWebSocket();
    }, RECONNECT_MS);
  }

  async function loadEffects() {
    try {
      const { createEffects } = await import("/assets/overlay-effects.js");
      effects = createEffects(canvas, { onUnusable: disableEffects });
    } catch (error) {
      disableEffects(error);
    }
  }

  function disableEffects(reason) {
    effects = null;
    canvas.hidden = true;
    current?.element.classList.add("has-flat-braces");
    console.warn("[Live Comment Overlay] Using the simple animation:", reason);
  }

  function playEffect(name, options) {
    try {
      effects?.[name](options);
    } catch (error) {
      disableEffects(error);
    }
  }

  /* ---------- Choosing what to play ---------- */

  function isWanted(comment) {
    return JSON.stringify(comment) === JSON.stringify(wanted);
  }

  function request(comment) {
    wanted = comment || null;
    wantedRevision += 1;
    if (playing) {
      setRate(HURRY_RATE);
    } else {
      playRequests();
    }
  }

  async function playRequests() {
    playing = true;
    try {
      await startup;
      while (playedRevision !== wantedRevision) {
        playedRevision = wantedRevision;
        setRate(1);
        const simple = !effects || reducedMotion.matches || document.hidden;
        if (simple) {
          playEffect("reset");
          await playSimply(wanted);
        } else if (wanted) {
          await (current ? recompile(wanted) : compile(wanted));
        } else if (current) {
          await decompile();
        }
      }
    } finally {
      setRate(1);
      playing = false;
    }
  }

  /* ---------- Building a card ---------- */

  function mountCard(comment) {
    const card = cardTemplate.content.firstElementChild.cloneNode(true);
    const find = (selector) => card.querySelector(selector);
    const manual = comment.manual === true;
    card.classList.toggle("is-manual", manual);
    showAuthorName(find(".author-name"), comment.authorName);
    fillAvatar(card, comment);
    find(".code-line").innerHTML = manual
      ? '<i class="code-keyword">await</i> stream.<i class="code-call">SayAsync</i>();'
      : '<i class="code-keyword">var</i> comment = <i class="code-keyword">await</i> chat.<i class="code-call">NextAsync</i>();';

    const text = find(".message-text");
    const words = String(comment.message).split(" ").map((word) => {
      const span = document.createElement("span");
      span.className = "word";
      span.textContent = keepCodeSymbolsAttached(word);
      return span;
    });
    words.forEach((span, index) => text.append(...(index ? [" ", span] : [span])));
    if (!/\p{L}/u.test(comment.message)) {
      text.dir = "rtl"; // dir="auto" would treat emoji-only messages as left-to-right
    }

    stage.append(card);
    const direction = getComputedStyle(text).direction;
    // Keep the author and line numbers on the side the message starts from.
    card.dir = direction;
    const lines = fitMessage(card, text, words);

    const gutter = find(".gutter");
    const lineNumbers = Array.from({ length: lines }, (_, index) => {
      const number = document.createElement("span");
      number.dataset.line = index + 1;
      return number;
    });
    gutter.append(...lineNumbers);
    const lastColumn = [...comment.message].length + 1;
    find(".status-position").textContent = `Ln ${lines}, Col ${lastColumn}`;
    find(".status-direction").textContent = direction.toUpperCase();

    const mounted = {
      element: card,
      find,
      text,
      words,
      lineNumbers,
      manual,
      direction,
      width: card.offsetWidth,
      height: card.offsetHeight,
    };
    drawFrame(mounted);
    mounted.wordBoxes = measureWords(mounted);
    mounted.cursor = placeCursor(mounted);
    return mounted;
  }

  function fillAvatar(card, comment) {
    const image = card.querySelector(".avatar-image");
    const showInitials = () => {
      image.remove();
      card.classList.add("has-initials");
      card.querySelector(".avatar").classList.add("is-initials");
    };
    card.querySelector(".avatar-fallback").textContent = initialsFor(comment.authorName);
    if (!comment.avatarUrl) {
      showInitials();
      return;
    }

    const largeUrl = largeAvatarUrl(comment.avatarUrl);
    image.addEventListener("error", () => {
      if (image.src === largeUrl && largeUrl !== comment.avatarUrl) {
        image.src = comment.avatarUrl;
      } else {
        // The frame is already drawn around the large avatar, so keep its size.
        image.remove();
      }
    });
    image.src = largeUrl;
  }

  // Chat rows carry 32px avatars; the same image is served at any size.
  function largeAvatarUrl(url) {
    return /^https:\/\/[^/]+\.(ggpht|googleusercontent)\.com\//.test(url)
      ? url.replace(/=s\d+(?=-|$)/, "=s240")
      : url;
  }

  function fitMessage(card, text, words) {
    const editor = text.parentElement;
    let lines = 0;
    for (const size of MESSAGE_SIZES) {
      editor.style.setProperty("--message-size", size);
      lines = Math.round(text.offsetHeight / parseFloat(getComputedStyle(text).lineHeight));
      if (lines <= COMFORTABLE_LINES) {
        break;
      }
    }

    if (lines > MAX_LINES) {
      text.classList.add("is-clamped");
      return MAX_LINES;
    }

    if (lines > 1) {
      // Wrapped text claims the full width even when every line is shorter.
      const range = document.createRange();
      range.setStartBefore(words[0]);
      range.setEndAfter(words[words.length - 1]);
      const textWidth =
        range.getBoundingClientRect().width +
        parseFloat(getComputedStyle(text).paddingInlineEnd) + 1;
      const spare = text.offsetWidth - textWidth;
      const needed = card.querySelector(".tab").offsetWidth + 4 * CHAMFER * designUnit();
      card.style.inlineSize = `${Math.ceil(Math.max(card.offsetWidth - spare, needed))}px`;
    }
    return lines;
  }

  // The window outline: a raised tab with a sloped end, and angled corners.
  function drawFrame({ element, find, width, height, direction }) {
    const unit = designUnit();
    const cut = CHAMFER * unit;
    const tabHeight = TAB_HEIGHT * unit;
    const tabEnd = find(".tab").offsetWidth;
    const statusTop = height - STATUS_HEIGHT * unit;
    const toPath = (points) =>
      `M${points.map(([x, y]) => `${direction === "rtl" ? width - x : x} ${y}`).join("L")}Z`;

    const outline = toPath([
      [0, cut],
      [cut, 0],
      [tabEnd, 0],
      [tabEnd + tabHeight * 0.55, tabHeight],
      [width - cut, tabHeight],
      [width, tabHeight + cut],
      [width, height - cut],
      [width - cut, height],
      [cut, height],
      [0, height - cut],
    ]);
    element.querySelectorAll(".frame-shape").forEach((path) => path.setAttribute("d", outline));
    find(".status-shape").setAttribute("d", toPath([
      [0, statusTop],
      [width, statusTop],
      [width, height - cut],
      [width - cut, height],
      [cut, height],
      [0, height - cut],
    ]));
    for (const bar of [find(".status-track"), find(".status-progress")]) {
      bar.setAttribute("y", statusTop);
      bar.setAttribute("width", width);
      bar.setAttribute("height", height - statusTop);
    }

    const middle = (tabHeight + height) / 2;
    const half = (height - tabHeight) / 2;
    const gap = BRACE_GAP * unit;
    find(".flat-brace-left").setAttribute("d", bracePath(-gap, middle, half, -unit));
    find(".flat-brace-right").setAttribute("d", bracePath(width + gap, middle, half, unit));
  }

  function bracePath(x, middle, half, outward) {
    const arm = -22 * outward;
    const tip = 20 * outward;
    const bend = 28 * Math.abs(outward);
    return [
      `M${x + arm} ${middle - half}`,
      `Q${x} ${middle - half} ${x} ${middle - half + bend}`,
      `V${middle - bend}`,
      `Q${x} ${middle} ${x + tip} ${middle}`,
      `Q${x} ${middle} ${x} ${middle + bend}`,
      `V${middle + half - bend}`,
      `Q${x} ${middle + half} ${x + arm} ${middle + half}`,
    ].join("");
  }

  // Word boxes relative to the text element, leaving out any that are cut off.
  function measureWords({ text, words }) {
    const origin = text.getBoundingClientRect();
    const lineHeight = parseFloat(getComputedStyle(text).lineHeight);
    return words.flatMap((word, index) =>
      [...word.getClientRects()].map((rect) => ({
        index,
        x: rect.left - origin.left,
        y: rect.top - origin.top,
        width: rect.width,
        height: rect.height,
        line: Math.floor((rect.top - origin.top + rect.height / 2) / lineHeight),
      })),
    ).filter(({ line }) => line < MAX_LINES);
  }

  // The cursor's stop after each word. Mixed-direction lines do not grow in one
  // direction, so it sits past everything typed on the line so far.
  function placeCursor({ text, wordBoxes, direction }) {
    if (text.classList.contains("is-clamped")) {
      return null;
    }

    const element = document.createElement("span");
    element.className = "cursor";
    text.append(element);
    const gap = element.offsetWidth * 0.4;
    const edges = new Map();
    const stops = wordBoxes.map(({ index, line, x, y, width, height }) => {
      const previous = edges.get(line);
      const edge = direction === "rtl"
        ? Math.min(previous ?? Infinity, x)
        : Math.max(previous ?? -Infinity, x + width);
      edges.set(line, edge);
      const left = direction === "rtl" ? edge - gap - element.offsetWidth : edge + gap;
      const top = y + (height - element.offsetHeight) / 2;
      return { index, transform: `translate(${left}px, ${top}px)` };
    });
    element.style.transform = stops.at(-1).transform;
    return { element, stops };
  }

  // What the 3D scene needs to line up with the page, in page pixels.
  function layoutOf(card, arrivals) {
    const unit = designUnit();
    const box = card.element.getBoundingClientRect();
    const text = card.text.getBoundingClientRect();
    const avatar = card.manual ? null : card.find(".avatar");
    const top = box.top + TAB_HEIGHT * unit;
    return {
      unit,
      manual: card.manual,
      body: { x: box.left, y: top, width: box.width, height: box.bottom - top },
      braceGap: BRACE_GAP * unit,
      avatar: avatar && {
        x: box.left + avatar.offsetLeft + avatar.offsetWidth / 2,
        y: box.top + avatar.offsetTop + avatar.offsetHeight / 2,
        radius: avatar.offsetHeight / 2,
      },
      words: card.wordBoxes.map((word) => ({
        x: text.left + word.x,
        y: text.top + word.y,
        width: word.width,
        height: word.height,
        at: arrivals ? arrivals[word.index] : 0,
      })),
    };
  }

  /* ---------- Transitions ---------- */

  async function compile(comment) {
    const card = mountCard(comment);
    current = card;
    const schedule = scheduleFor(card, 850);
    playEffect("compile", { ...layoutOf(card, schedule.arrivals), ...schedule });
    openCard(card, schedule, ["Building…", "✓ Build succeeded"]);
    await wait(schedule.end);
  }

  // The braces snap shut on the old message and reopen on the new one.
  async function recompile(comment) {
    const previous = current;
    const card = mountCard(comment);
    const schedule = scheduleFor(card, 1250);
    const shut = { start: 250, duration: 750 };
    playEffect("recompile", {
      from: layoutOf(previous),
      to: layoutOf(card, schedule.arrivals),
      shut,
      ...schedule,
    });
    closeCard(previous, shut);
    openCard(card, schedule, ["Hot reload…", "✓ Hot reload succeeded"]);
    await wait(shut.start + shut.duration);
    previous.element.remove();
    current = card;
    await wait(schedule.end - shut.start - shut.duration);
  }

  async function decompile() {
    const shut = { start: 350, duration: 800 };
    playEffect("decompile", { ...layoutOf(current), shut });
    closeCard(current, shut);
    await wait(shut.start + shut.duration);
    removeCurrent();
    await wait(500);
  }

  // Everything that follows the braces starting to open at `openAt`.
  function scheduleFor(card, openAt) {
    const open = { start: openAt, duration: 950 };
    const typingAt = openAt + 850;
    const typingFor = Math.min(1500, 95 * card.words.length);
    const arrivals = card.words.map((_, index) =>
      typingAt + (typingFor * index) / Math.max(1, card.words.length - 1),
    );
    return { open, avatarAt: openAt + 620, arrivals, end: typingAt + typingFor + 350 };
  }

  function openCard(card, { open, avatarAt, arrivals, end }, [busy, done]) {
    animate(card.element, { clipPath: [closedClip(card), openClip()] }, {
      delay: open.start,
      duration: open.duration,
      easing: easeInOutCss,
    });

    if (!card.manual) {
      animate(
        card.find(".avatar"),
        { opacity: [0, 1, 1], transform: ["perspective(600px) rotateY(-200deg) scale(0.3)", "none"] },
        { delay: avatarAt, duration: 900, easing: EASE_BACK },
      );
    }
    animate(card.find(".tab"), { opacity: [0, 1] }, { delay: avatarAt + 250, duration: 450 });
    animate(card.find(".code-line"), { opacity: [0, 1] }, { delay: open.start + 450, duration: 500 });

    typeWords(card, arrivals);

    card.find(".status-busy").textContent = busy;
    card.find(".status-done").textContent = done;
    const doneAt = end - 300;
    animate(card.find(".status-progress"), { transform: ["scaleX(0)", "scaleX(1)"] }, {
      delay: open.start + 300,
      duration: doneAt - open.start - 300,
      easing: "ease-in-out",
    });
    animate(card.find(".status-busy"), { opacity: [1, 0] }, { delay: doneAt, duration: 150, fill: "both" });
    animate(card.find(".status-done"), { opacity: [0, 1] }, { delay: doneAt + 100, duration: 250 });
  }

  function typeWords(card, arrivals) {
    card.words.forEach((word, index) => {
      animate(word, { opacity: [0, 1] }, { delay: arrivals[index], duration: 220, easing: EASE_OUT });
    });
    card.lineNumbers.forEach((number, line) => {
      const first = card.wordBoxes.find((word) => word.line === line);
      animate(number, { opacity: [0, 1] }, {
        delay: arrivals[first?.index ?? 0] - 80,
        duration: 250,
      });
    });

    if (card.cursor) {
      const { element, stops } = card.cursor;
      const start = arrivals[0];
      const duration = Math.max(1, arrivals.at(-1) - start);
      animate(element, { opacity: [0, 1] }, { delay: start, duration: 1 });
      animate(
        element,
        stops.map(({ index, transform }) => ({
          transform,
          offset: Math.min(1, (arrivals[index] - start) / duration),
          easing: "steps(1, end)",
        })),
        { delay: start, duration },
      );
    }
  }

  function closeCard(card, { start, duration }) {
    animate(card.text, { opacity: [1, 0] }, { duration: 450, fill: "both" });
    animate(card.element, { clipPath: [openClip(), closedClip(card)] }, {
      delay: start,
      duration,
      easing: easeInOutCss,
      fill: "both",
    });
  }

  // The card is revealed exactly as far as the braces have travelled.
  function openClip() {
    const unit = designUnit();
    return `inset(${-60 * unit}px ${-BRACE_GAP * unit}px ${-40 * unit}px)`;
  }

  function closedClip(card) {
    const unit = designUnit();
    const bodyHeight = card.height - TAB_HEIGHT * unit;
    const bottom = Math.max(0, (bodyHeight - CLOSED_BRACE_HEIGHT * unit) / 2);
    const top = bottom + TAB_HEIGHT * unit;
    return `inset(${top}px calc(50% + 1px) ${bottom}px)`;
  }

  async function playSimply(comment) {
    const previous = current;
    const move = !reducedMotion.matches;
    if (previous) {
      animate(previous.element, { opacity: [1, 0] }, { duration: 300, fill: "both" });
      await wait(300);
      removeCurrent();
    }
    if (comment) {
      current = mountCard(comment);
      current.element.classList.add("has-flat-braces");
      current.find(".status-done").textContent = "✓ Build succeeded";
      const slide = move ? { transform: [`translateY(${24 * designUnit()}px)`, "none"] } : {};
      animate(current.element, { opacity: [0, 1], ...slide }, { duration: 600, easing: EASE_OUT });
      await wait(600);
    }
  }

  function removeCurrent() {
    current.element.remove();
    current = null;
  }

  // Elements rest in their final state, so entrances only need to hold their first frame.
  function animate(element, keyframes, timing) {
    const animation = element.animate(keyframes, { fill: "backwards", ...timing });
    animation.playbackRate = rate;
    return animation;
  }

  /* ---------- Time ---------- */

  function wait(ms) {
    return new Promise((resolve) => {
      pendingWait = { resolve, remaining: ms, since: performance.now(), timer: 0 };
      pendingWait.timer = setTimeout(resolve, ms / rate);
    });
  }

  function setRate(next) {
    if (next === rate) {
      return;
    }
    if (pendingWait) {
      const now = performance.now();
      pendingWait.remaining -= (now - pendingWait.since) * rate;
      pendingWait.since = now;
      clearTimeout(pendingWait.timer);
      pendingWait.timer = setTimeout(pendingWait.resolve, Math.max(0, pendingWait.remaining) / next);
    }
    rate = next;
    playEffect("setRate", rate);
    for (const animation of document.getAnimations()) {
      if (!(animation instanceof CSSAnimation)) {
        animation.playbackRate = rate;
      }
    }
  }

  /* ---------- Helpers ---------- */

  function designUnit() {
    return Math.max(0.5, window.innerWidth / 1920);
  }

  // Inside Persian text, ".NET" and "C#" would otherwise render as "NET." and "#C":
  // a left-to-right mark ties the symbol to its word.
  function keepCodeSymbolsAttached(word) {
    return word
      .replace(/^(?=[.@#]+[A-Za-z])/, "\u200e")
      .replace(/([A-Za-z][#+]+)(?=\P{L}*$)/u, "$1\u200e");
  }

  function showAuthorName(element, name) {
    const value = String(name || "").trim();
    // Latin names stay left-to-right, so a long one is cut at its end.
    const latin = /^\P{L}*\p{Script=Latin}/u.test(value);
    element.dir = latin ? "ltr" : "rtl";
    element.textContent = latin ? value : displayAuthorName(value);
  }

  function displayAuthorName(value) {
    if (!value.startsWith("@") || value.length === 1) {
      return value;
    }

    const withoutAt = value.slice(1).trim();
    return `${withoutAt}@`;
  }

  function initialsFor(name) {
    const chars = Array.from(String(name || "?").trim()).filter((char) => char !== "@");
    return chars.slice(0, 2).join("").toUpperCase() || "?";
  }
})();
