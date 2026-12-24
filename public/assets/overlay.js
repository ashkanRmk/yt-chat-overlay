(function initOverlay() {
  const card = document.querySelector("#comment-card");
  const edgeTrace = card.querySelector(".edge-trace");
  const contentTemplate = document.querySelector("#card-content");
  const canvas = document.querySelector("#effects");

  const MESSAGE_SIZES = [40, 36, 33, 30];
  const COMFORTABLE_LINES = 3;
  const MAX_LINES = 4;
  const STARTUP_LIMIT_MS = 1500;
  const RECONNECT_MS = 1000;

  const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
  const EASE_IN_OUT = "cubic-bezier(0.65, 0, 0.35, 1)";

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  // What the operator last asked for, versus what is on screen. Requests made
  // during a transition overwrite each other, so only the newest one is played.
  let wanted = null;
  let wantedRevision = 0;
  let playedRevision = 0;
  let playing = false;
  let currentContent = null;
  let heardFromSocket = false;
  let reconnectTimer = null;

  // three.js is decoration: if it cannot load or run, `effects` stays null and
  // the overlay falls back to a plain HTML animation.
  let effects = null;
  const startup = Promise.race([
    Promise.allSettled([loadEffects(), document.fonts.load('700 40px "Vazir"', "سلام Aa")]),
    wait(STARTUP_LIMIT_MS),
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
    console.warn("[Live Comment Overlay] Using the simple animation:", reason);
  }

  function playEffect(name, options) {
    try {
      effects[name](options);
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
    playRequests();
  }

  async function playRequests() {
    if (playing) {
      return;
    }

    playing = true;
    try {
      await startup;
      while (playedRevision !== wantedRevision) {
        playedRevision = wantedRevision;
        const simple = !effects || reducedMotion.matches || document.hidden;
        if (wanted) {
          const next = mountContent(wanted);
          if (currentContent) {
            await (simple ? simpleRecompile(next) : recompile(next));
          } else {
            await (simple ? simpleCompile(next) : compile(next));
          }
        } else if (currentContent) {
          await (simple ? simpleDecompile() : decompile());
        }
      }
    } finally {
      playing = false;
    }
  }

  /* ---------- Content and layout ---------- */

  function mountContent(comment) {
    const content = contentTemplate.content.firstElementChild.cloneNode(true);
    const manual = comment.manual === true;
    content.classList.toggle("is-manual", manual);
    content.querySelector(".author-name").textContent = displayAuthorName(comment.authorName);
    content.querySelector(".avatar-fallback").textContent = initialsFor(comment.authorName);

    const avatar = content.querySelector(".avatar-image");
    avatar.addEventListener("error", () => avatar.remove());
    if (comment.avatarUrl) {
      avatar.src = comment.avatarUrl;
    } else {
      avatar.remove();
    }

    const text = content.querySelector(".message-text");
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
    const cursor = document.createElement("span");
    cursor.className = "cursor";
    text.append(cursor);

    card.hidden = false;
    card.append(content);
    // Keep the author on the side the message starts from.
    content.dir = getComputedStyle(text).direction;
    fitMessage(content, text, words);

    return {
      element: content,
      identity: content.querySelector(".identity"),
      cursor,
      words,
      manual,
      width: content.offsetWidth,
      height: content.offsetHeight,
    };
  }

  function fitMessage(content, text, words) {
    let lines = 0;
    for (const size of MESSAGE_SIZES) {
      text.style.setProperty("--message-size", size);
      lines = Math.round(text.offsetHeight / parseFloat(getComputedStyle(text).lineHeight));
      if (lines <= COMFORTABLE_LINES) {
        break;
      }
    }

    if (lines > MAX_LINES) {
      text.classList.add("is-clamped");
      return;
    }

    if (lines > 1) {
      // Wrapped text claims the full width even when every line is shorter.
      const range = document.createRange();
      range.setStartBefore(words[0]);
      range.setEndAfter(words[words.length - 1]);
      const { width } = range.getBoundingClientRect();
      const textStyle = getComputedStyle(text);
      const contentStyle = getComputedStyle(content);
      const textWidth = width + 1 + parseFloat(textStyle.paddingInlineEnd);
      const innerWidth = Math.max(textWidth, content.querySelector(".identity").offsetWidth);
      content.style.inlineSize = `${Math.ceil(
        innerWidth + parseFloat(contentStyle.paddingLeft) + parseFloat(contentStyle.paddingRight),
      )}px`;
    }
  }

  function applyCard(content) {
    card.style.width = `${content.width}px`;
    card.style.height = `${content.height}px`;
    card.classList.toggle("is-manual", content.manual);
  }

  // Screen geometry the glyphs aim for. Derived from the card's resting corner
  // rather than its own rectangle, which may be mid-animation.
  function geometryOf(content, arrivals) {
    const stage = card.offsetParent.getBoundingClientRect();
    const left = stage.left + card.offsetLeft;
    const bottom = stage.top + card.offsetTop + card.offsetHeight;
    const cardRect = {
      x: left,
      y: bottom - content.height,
      width: content.width,
      height: content.height,
    };
    const textBox = content.words[0].parentElement;
    const textBottom = bottom - content.height + textBox.offsetTop + textBox.offsetHeight;
    // Client rects include the card's transform, so measure relative to the content box.
    const origin = content.element.getBoundingClientRect();
    const words = [];
    content.words.forEach((word, index) => {
      for (const rect of word.getClientRects()) {
        const target = {
          x: cardRect.x + rect.left - origin.left,
          y: cardRect.y + rect.top - origin.top,
          width: rect.width,
          height: rect.height,
          at: arrivals ? arrivals[index] : 0,
        };
        if (target.y + target.height / 2 < textBottom) {
          words.push(target);
        }
      }
    });
    return { card: cardRect, words };
  }

  /* ---------- Transitions ---------- */

  // Each resolves once the card can take the next request; glyphs may still be settling.

  async function compile(next) {
    applyCard(next);
    currentContent = next;

    const arrivals = spread(next.words.length, 300, 260);
    const trace = { start: 100, duration: 620 };
    playEffect("compile", {
      ...geometryOf(next, arrivals),
      trace,
      manual: next.manual,
      unit: designUnit(),
    });

    animate(card, { opacity: [0, 1] }, { delay: 120, duration: 240 });
    animate(
      card,
      { transform: ["perspective(1400px) rotateX(-16deg) translateY(28px)", "perspective(1400px)"] },
      { delay: 120, duration: 620, easing: EASE_OUT },
    );
    animate(
      edgeTrace,
      { strokeDashoffset: [1, 0] },
      { delay: trace.start, duration: trace.duration, easing: EASE_IN_OUT },
    );
    revealIdentity(next, 240);
    revealWords(next, arrivals);
    await wait(760);
  }

  async function recompile(next) {
    const previous = currentContent;
    const from = geometryOf(previous);
    applyCard(next);
    currentContent = next;

    const arrivals = spread(next.words.length, 320, 220);
    const to = geometryOf(next, arrivals);
    playEffect("recompile", { from, to, manual: next.manual, unit: designUnit() });

    animate(previous.element, { opacity: [1, 0] }, { duration: 200, fill: "both" });
    resizeCard(previous, next, { delay: 80, duration: 420, easing: EASE_IN_OUT });
    revealIdentity(next, 260);
    revealWords(next, arrivals);
    await wait(700);
    previous.element.remove();
  }

  async function decompile() {
    const previous = currentContent;
    playEffect("decompile", {
      ...geometryOf(previous),
      manual: previous.manual,
      unit: designUnit(),
    });

    const exits = [
      animate(previous.element, { opacity: [1, 0] }, { duration: 200, fill: "both" }),
      animate(
        edgeTrace,
        { strokeDashoffset: [0, -1] },
        { duration: 380, easing: EASE_IN_OUT, fill: "both" },
      ),
      animate(card, { opacity: [1, 0] }, { delay: 160, duration: 240, fill: "both" }),
    ];
    await wait(420);
    emptyCard(exits);
  }

  async function simpleCompile(next) {
    applyCard(next);
    currentContent = next;
    animate(
      card,
      reducedMotion.matches
        ? { opacity: [0, 1] }
        : { opacity: [0, 1], transform: ["translateY(16px)", "none"] },
      { duration: 280, easing: EASE_OUT },
    );
    await wait(280);
  }

  async function simpleRecompile(next) {
    const previous = currentContent;
    applyCard(next);
    currentContent = next;
    animate(previous.element, { opacity: [1, 0] }, { duration: 140, fill: "both" });
    if (!reducedMotion.matches) {
      resizeCard(previous, next, { duration: 260, easing: EASE_IN_OUT });
    }
    animate(next.element, { opacity: [0, 1] }, { delay: 140, duration: 180 });
    await wait(320);
    previous.element.remove();
  }

  async function simpleDecompile() {
    const exits = [animate(card, { opacity: [1, 0] }, { duration: 200, fill: "both" })];
    await wait(200);
    emptyCard(exits);
  }

  function emptyCard(exits) {
    card.hidden = true;
    currentContent.element.remove();
    currentContent = null;
    exits.forEach((exit) => exit.cancel());
  }

  function resizeCard(previous, next, timing) {
    animate(
      card,
      {
        width: [`${previous.width}px`, `${next.width}px`],
        height: [`${previous.height}px`, `${next.height}px`],
      },
      timing,
    );
  }

  function revealIdentity(content, delay) {
    animate(content.identity, { opacity: [0, 1] }, { delay, duration: 260 });
  }

  function revealWords(content, arrivals) {
    content.words.forEach((word, index) => {
      animate(
        word,
        { opacity: [0, 1], top: ["0.3em", "0em"] },
        { delay: arrivals[index], duration: 160, easing: EASE_OUT },
      );
    });
    animate(content.cursor, { opacity: [0, 1] }, { delay: arrivals.at(-1) + 140, duration: 1 });
  }

  // Elements rest in their final state, so entrances only need to hold their first frame.
  function animate(element, keyframes, timing) {
    return element.animate(keyframes, { fill: "backwards", ...timing });
  }

  /* ---------- Helpers ---------- */

  function spread(count, start, duration) {
    return Array.from({ length: count }, (_, index) =>
      count === 1 ? start : start + (duration * index) / (count - 1),
    );
  }

  function designUnit() {
    return Math.max(0.5, window.innerWidth / 1920);
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // Inside Persian text, ".NET" and "C#" would otherwise render as "NET." and "#C":
  // a left-to-right mark ties the symbol to its word.
  function keepCodeSymbolsAttached(word) {
    return word
      .replace(/^(?=[.@#]+[A-Za-z])/, "\u200e")
      .replace(/([A-Za-z][#+]+)(?=\P{L}*$)/u, "$1\u200e");
  }

  function displayAuthorName(name) {
    const value = String(name || "").trim();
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
