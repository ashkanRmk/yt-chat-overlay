// The live chat as a git graph for OBS: /chat?v=VIDEO_ID
//   side=right   put the graph on the right edge (default: left)
//   keep=120     seconds a message stays before it fades (default: 60, 0 = until pushed out)
//   demo=1       play sample messages instead of a real chat
(function initChatStream() {
  const { initialsFor, keepCodeSymbolsAttached, largeAvatarUrl, showAuthorName } = window.OverlayText;

  const stream = document.querySelector("#stream");
  const commits = document.querySelector("#commits");
  const commitTemplate = document.querySelector("#commit-template");
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");

  const options = new URLSearchParams(window.location.search);
  const videoId = options.get("v");
  const onRight = options.get("side") === "right";
  const keepMs = Math.max(0, Number(options.get("keep") ?? 60) || 0) * 1000;

  const COLORS = ["#9b7cff", "#56d9ff", "#ff7ab8", "#7dffb8", "#ffb86b", "#7aa2ff", "#f29bff", "#5ff0dc"];
  const ROLE_REFS = { owner: "(HEAD → owner)", moderator: "(tag: mod)", member: "(tag: member)" };
  const SHARDS = ["{", "}", "<", "/>", ";", "=>", "&&", "++", "#", "()", "[]", "::"];
  const HASH_LENGTH = 7;

  const MAX_QUEUE = 40;
  const RECONNECT_MS = 2000;
  const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
  const EASE_BACK = "cubic-bezier(0.34, 1.5, 0.5, 1)";

  const shown = []; // newest first
  const queue = [];
  const received = new Set();
  let committing = false;
  let lastLane = 1;

  stream.classList.toggle("is-right", onRight);
  window.addEventListener("resize", layOut);

  if (options.has("demo")) {
    playDemo();
  } else if (videoId) {
    connect();
  }

  function connect() {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(
      `${scheme}://${window.location.host}/ws/chat?v=${encodeURIComponent(videoId)}`,
    );

    socket.addEventListener("message", (event) => {
      const frame = JSON.parse(event.data);
      if (frame.type === "init" || frame.type === "add") {
        frame.messages.forEach(receive);
      }
      if (frame.type === "remove") {
        remove((message) => (frame.id ? message.id === frame.id : message.authorId === frame.authorId));
      }
    });
    // Nothing is shown on stream while disconnected; it just picks up again.
    socket.addEventListener("close", () => setTimeout(connect, RECONNECT_MS));
  }

  /* ---------- Queue ---------- */

  function receive(message) {
    if (received.has(message.id)) {
      return;
    }
    received.add(message.id);
    queue.push(message);
    if (queue.length > MAX_QUEUE) {
      // Too fast to read anyway: keep up with the chat, but never drop a paid message.
      const oldest = queue.findIndex(({ kind }) => kind === "text");
      queue.splice(Math.max(0, oldest), 1);
    }
    commitNext();
  }

  async function commitNext() {
    if (committing) {
      return;
    }
    committing = true;
    await document.fonts.load('700 28px "Vazir"', "سلام Aa").catch(() => {});
    while (queue.length) {
      commit(queue.shift());
      await wait(queue.length > 12 ? 180 : queue.length > 4 ? 450 : 1100);
    }
    committing = false;
  }

  function remove(matches) {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      if (matches(queue[index])) {
        queue.splice(index, 1);
      }
    }
    // Moderated messages must leave the stream at once, without ceremony.
    shown.filter(({ message }) => matches(message)).forEach((entry) => retire(entry, 150));
  }

  /* ---------- Commits ---------- */

  function commit(message) {
    const element = commitTemplate.content.firstElementChild.cloneNode(true);
    const find = (selector) => element.querySelector(selector);
    const seed = hashOf(message.authorId || message.authorName);
    const special = message.kind !== "text";

    // Neighbouring commits sit on different lanes, like parallel branches.
    lastLane = 1 - lastLane;
    element.style.setProperty("--lane", lastLane);
    element.style.setProperty(
      "--color",
      message.kind === "paid" ? "#ffc857" : message.kind === "membership" ? "#5dffab" : COLORS[seed % COLORS.length],
    );
    element.classList.add(`is-${message.kind}`);
    drawBranch(element, lastLane);

    const hash = hashOf(message.id).toString(16).padStart(8, "0").slice(0, HASH_LENGTH);
    find(".hash").textContent = hash;
    showAuthorName(find(".author"), message.authorName);
    const ref = ROLE_REFS[message.role];
    find(".ref").hidden = !ref;
    find(".ref").textContent = ref || "";
    if (special) {
      find(".release").hidden = false;
      find(".release").textContent = message.kind === "paid" ? `release ${message.detail}` : `merge: ${message.detail || "new member"}`;
    }
    fillAvatar(find(".node-face"), message);
    const words = fillMessage(find(".message"), message.parts);

    const entry = { message, element, timer: 0 };
    commits.append(element);
    entry.height = element.offsetHeight;
    shown.unshift(entry);
    stream.classList.add("is-live");
    layOut();
    if (keepMs) {
      entry.timer = setTimeout(() => retire(entry, 1400), keepMs);
    }

    if (reducedMotion.matches) {
      element.animate({ opacity: [0, 1] }, { duration: 300 });
    } else {
      play(element, words, hash, special);
    }
  }

  function fillAvatar(face, message) {
    face.querySelector(".node-initials").textContent = initialsFor(message.authorName);
    if (!message.avatarUrl) {
      return;
    }
    const image = new Image();
    image.alt = "";
    image.addEventListener("error", () => image.remove());
    image.src = largeAvatarUrl(message.avatarUrl);
    face.append(image);
  }

  // Returns the inline pieces to reveal one by one.
  function fillMessage(container, parts) {
    const pieces = [];
    for (const part of parts) {
      if (part.imageUrl) {
        const image = new Image();
        image.alt = part.text;
        image.src = part.imageUrl;
        container.append(image);
        pieces.push(image);
        continue;
      }
      for (const word of part.text.split(/(\s+)/)) {
        if (!word.trim()) {
          container.append(word ? " " : "");
          continue;
        }
        const span = document.createElement("span");
        span.textContent = keepCodeSymbolsAttached(word);
        container.append(span);
        pieces.push(span);
      }
    }
    if (!/\p{L}/u.test(container.textContent)) {
      container.dir = onRight ? "rtl" : "ltr"; // emoji only: start next to the avatar
    }
    return pieces;
  }

  // Leaves the main line below the avatar and merges back above it. Uses the
  // SVG's own units: the line is at x = 20 and the avatar's centre at y = 75.
  function drawBranch(element, lane) {
    const node = 74 + lane * 26;
    element.querySelector(".branch-out").setAttribute("d", `M20 146C20 112 ${node} 122 ${node} 75`);
    element.querySelector(".branch-merge").setAttribute("d", `M${node} 75C${node} 28 20 38 20 4`);
  }

  // Newest at the bottom; older ones rise, dim, and leave past the top.
  function layOut() {
    let offset = 0;
    [...shown].forEach((entry, index) => {
      entry.height = entry.element.offsetHeight;
      entry.element.style.transform = `translateY(${-offset}px)`;
      entry.element.style.opacity = Math.max(0.35, 1 - Math.max(0, index - 3) * 0.13);
      offset += entry.height;
      if (offset - entry.height > stream.offsetHeight) {
        retire(entry, 0);
      }
    });
    stream.classList.toggle("is-live", shown.length > 0);
  }

  async function retire(entry, duration) {
    const index = shown.indexOf(entry);
    if (index < 0) {
      return;
    }
    clearTimeout(entry.timer);
    shown.splice(index, 1);
    if (duration) {
      const drift = reducedMotion.matches || duration < 500 ? {} : { translate: ["0", `${onRight ? 60 : -60}px 0`], filter: ["blur(0)", "blur(6px)"] };
      await entry.element
        .animate({ opacity: [getComputedStyle(entry.element).opacity, 0], ...drift }, { duration, easing: "ease-in", fill: "forwards" })
        .finished;
    }
    entry.element.remove();
    layOut();
  }

  /* ---------- Animation ---------- */

  function play(element, words, hash, special) {
    const find = (selector) => element.querySelector(selector);
    const unit = Math.max(0.5, window.innerWidth / 1920);
    const arrive = 620; // when the pulse reaches the avatar

    // A pulse runs up the line and out along the new branch.
    const branch = find(".branch-out");
    const mirror = onRight ? -1 : 1;
    const path = [0, 0.25, 0.5, 0.75, 1].map((position) => {
      const point = branch.getPointAtLength(branch.getTotalLength() * position);
      return `translate(${point.x * unit * mirror}px, ${(point.y - 42) * unit}px)`;
    });
    find(".spark").animate(
      [
        { transform: `translate(${20 * unit * mirror}px, ${element.offsetHeight + 60 * unit}px)`, opacity: 0 },
        ...path.map((transform) => ({ transform, opacity: 1 })),
        { transform: `${path.at(-1)} scale(0)`, opacity: 0 },
      ],
      { duration: arrive + 130, easing: "ease-in-out" },
    );
    animate(branch, { strokeDashoffset: [1, 0] }, { delay: 180, duration: arrive - 180, easing: "ease-in-out" });
    animate(find(".branch-merge"), { strokeDashoffset: [1, 0] }, { delay: arrive + 100, duration: 600, easing: EASE_OUT });

    // The commit lands: the avatar flips in and sends out a ring.
    animate(
      find(".node-frame"),
      { transform: ["perspective(400px) rotateY(-180deg) scale(0)", "perspective(400px)"] },
      { delay: arrive - 60, duration: 800, easing: EASE_BACK },
    );
    find(".node-ring").animate(
      { transform: ["scale(0.9)", `scale(${special ? 3.4 : 2.3})`], opacity: [0.8, 0] },
      { delay: arrive, duration: special ? 1200 : 800, easing: EASE_OUT },
    );
    if (special) {
      throwShards(element, arrive, unit);
    }

    const slide = `${-18 * mirror * unit}px 0`;
    animate(find(".body"), { opacity: [0, 1] }, { delay: arrive + 80, duration: 300 });
    animate(find(".meta"), { translate: [slide, "0"] }, { delay: arrive + 80, duration: 600, easing: EASE_OUT });
    decode(find(".hash"), hash, arrive + 80);
    animate(
      find(".release"),
      { transform: ["scaleX(0)", "none"], opacity: [0, 1] },
      { delay: arrive + 260, duration: 600, easing: EASE_BACK },
    );

    // The message streams in: each word starts as a coloured blur and sharpens.
    const start = arrive + (special ? 620 : 330);
    const gap = Math.min(85, 1500 / Math.max(1, words.length));
    const color = getComputedStyle(element).getPropertyValue("--color");
    words.forEach((word, index) => {
      animate(
        word,
        { opacity: [0, 1, 1], filter: ["blur(9px)", "blur(0)", "blur(0)"], color: [color, color, "#f6f6fc"] },
        { delay: start + index * gap, duration: 620, easing: "ease-out" },
      );
    });
  }

  function throwShards(element, delay, unit) {
    SHARDS.forEach((symbol, index) => {
      const shard = document.createElement("i");
      shard.className = "shard";
      shard.textContent = symbol;
      element.append(shard);
      const angle = (index / SHARDS.length) * Math.PI * 2 + Math.random() * 0.5;
      const distance = (90 + Math.random() * 130) * unit;
      const x = Math.cos(angle) * distance;
      const y = Math.sin(angle) * distance;
      shard
        .animate(
          [
            { transform: "scale(0)", opacity: 1 },
            { transform: `translate(${x}px, ${y}px) rotate(${angle * 90}deg) scale(1.2)`, opacity: 1, offset: 0.55 },
            { transform: `translate(${x * 1.15}px, ${y * 1.15 + 50 * unit}px) rotate(${angle * 160}deg) scale(0.6)`, opacity: 0 },
          ],
          { delay, duration: 1700, easing: EASE_OUT, fill: "both" },
        )
        .finished.then(() => shard.remove());
    });
  }

  // The hash flickers through random digits, settling from left to right.
  function decode(element, hash, delay) {
    const steps = 12;
    let step = 0;
    setTimeout(function next() {
      const settled = Math.floor((step / steps) * HASH_LENGTH);
      element.textContent = Array.from(hash, (digit, index) =>
        index < settled ? digit : Math.floor(Math.random() * 16).toString(16),
      ).join("");
      step += 1;
      if (step <= steps) {
        setTimeout(next, 45);
      }
    }, delay);
  }

  // Elements rest in their final state, so entrances only need to hold their first frame.
  function animate(element, keyframes, timing) {
    return element.animate(keyframes, { fill: "backwards", ...timing });
  }

  /* ---------- Helpers ---------- */

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // FNV-1a: stable colours per author, and a believable commit hash per message.
  function hashOf(text) {
    let hash = 0x811c9dc5;
    for (const char of String(text)) {
      hash = Math.imul(hash ^ char.codePointAt(0), 0x01000193) >>> 0;
    }
    return hash;
  }

  async function playDemo() {
    const avatar = "/assets/fixture-avatar.svg";
    const samples = [
      ["@sara_dev", "سلام! بالاخره به استریم رسیدم 👋", "", "text", "", avatar],
      ["@HappyDeveloper", "That refactor was so clean 🔥", "member", "text", "", ""],
      ["@علی", "به نظرت .NET 10 برای پروژه جدید خوبه یا صبر کنم؟", "", "text", "", avatar],
      ["@neda_codes", "عالی بود، ادامه بده!", "", "paid", "$5.00", avatar],
      ["@mod_reza", "لطفا سوال‌هاتون رو با علامت سوال بفرستید تا گم نشه", "moderator", "text", "", ""],
      ["@kestrel_fan", "Why Kestrel and not Node?", "", "text", "", avatar],
      ["@new_friend", "", "member", "membership", "Welcome to the team!", avatar],
      ["@streamer", "الان جواب میدم 😄", "owner", "text", "", avatar],
    ];
    for (let index = 0; ; index += 1) {
      const [authorName, text, role, kind, detail, avatarUrl] = samples[index % samples.length];
      receive({
        id: `demo-${index}`,
        authorId: authorName,
        authorName,
        avatarUrl,
        role,
        kind,
        detail,
        parts: text ? [{ text }] : [],
      });
      await wait(2600);
    }
  }
})();
