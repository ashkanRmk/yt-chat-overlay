(function initControlPage() {
  const overlayInput = document.querySelector("#overlay-url");
  const copyOverlayButton = document.querySelector("#copy-overlay");
  const openOverlayButton = document.querySelector("#open-overlay");
  const clearOverlayButton = document.querySelector("#clear-overlay");
  const connectionStatus = document.querySelector("#connection-status");
  const connectionLabel = document.querySelector("#connection-label");
  const previewCard = document.querySelector("#preview-card");
  const previewAvatar = document.querySelector("#preview-avatar");
  const previewAuthor = document.querySelector("#preview-author");
  const previewMessage = document.querySelector("#preview-message");
  const manualForm = document.querySelector("#manual-form");
  const manualInput = document.querySelector("#manual-input");
  const manualStatus = document.querySelector("#manual-status");
  const chatForm = document.querySelector("#chat-form");
  const chatLink = document.querySelector("#chat-link");
  const chatSide = document.querySelector("#chat-side");
  const chatStatus = document.querySelector("#chat-status");
  const chatResult = document.querySelector("#chat-result");
  const chatUrl = document.querySelector("#chat-url");
  const popupUrl = document.querySelector("#popup-url");
  const fixtureItems = document.querySelector("#fixture-items");
  const addFixtureMessageButton = document.querySelector("#add-fixture-message");

  overlayInput.value = `${window.location.origin}/overlay`;

  copyOnClick(copyOverlayButton, () => overlayInput.value);

  openOverlayButton.addEventListener("click", () => {
    window.open(overlayInput.value, "live-comment-overlay", "width=1280,height=720");
  });

  clearOverlayButton.addEventListener("click", async () => {
    clearOverlayButton.disabled = true;
    try {
      await postJson("/api/comments/clear");
      flashButton(clearOverlayButton, "Cleared");
    } finally {
      clearOverlayButton.disabled = false;
    }
  });

  manualForm.addEventListener("submit", async (event) => {
    event.preventDefault();

    const message = manualInput.value.trim();
    if (!message) {
      setManualStatus("Type a message first.", true);
      return;
    }

    const submitButton = manualForm.querySelector("button[type=submit]");
    submitButton.disabled = true;
    try {
      await postJson("/api/comments/show", { message, manual: true });
      setManualStatus("Shown on overlay.", false);
    } catch (error) {
      setManualStatus(error.message, true);
    } finally {
      submitButton.disabled = false;
    }
  });

  initChatPanel();
  initFixturePanel();

  fetch("/api/comments/current")
    .then((response) => response.json())
    .then((payload) => renderPreview(payload.comment))
    .catch(() => setConnection("offline"));

  connectWebSocket();

  async function postJson(path, payload = {}) {
    const response = await fetch(path, {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      throw new Error(problem?.error || `Request failed with ${response.status}`);
    }

    return response.json();
  }

  function connectWebSocket() {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    const socket = new WebSocket(`${scheme}://${window.location.host}/ws`);

    socket.addEventListener("open", () => setConnection("online"));
    socket.addEventListener("message", (event) => {
      const payload = JSON.parse(event.data);
      if (payload.type === "init" || payload.type === "show") {
        renderPreview(payload.comment);
      }
      if (payload.type === "clear") {
        renderPreview(null);
      }
    });
    socket.addEventListener("close", () => {
      setConnection("offline");
      setTimeout(connectWebSocket, 1000);
    });
    socket.addEventListener("error", () => setConnection("offline"));
  }

  function initChatPanel() {
    let chatPath = "";

    chatForm.addEventListener("submit", async (event) => {
      event.preventDefault();

      const submitButton = chatForm.querySelector("button[type=submit]");
      submitButton.disabled = true;
      chatResult.hidden = true;
      setStatus(chatStatus, "Checking the chat…", false);
      try {
        ({ path: chatPath } = await postJson("/api/chat/connect", { url: chatLink.value }));
        const videoId = new URLSearchParams(chatPath.split("?")[1]).get("v");
        popupUrl.value = `https://www.youtube.com/live_chat?is_popout=1&v=${videoId}`;
        showChatUrl();
        chatResult.hidden = false;
        setStatus(chatStatus, "Chat found. Add this URL to OBS as a browser source.", false);
      } catch (error) {
        setStatus(chatStatus, error.message, true);
      } finally {
        submitButton.disabled = false;
      }
    });
    chatSide.addEventListener("change", showChatUrl);

    copyOnClick(document.querySelector("#copy-chat"), () => chatUrl.value);
    copyOnClick(document.querySelector("#copy-popup"), () => popupUrl.value);
    copyOnClick(document.querySelector("#copy-chat-css"), async () => {
      const response = await fetch("/assets/youtube-chat.css");
      return response.text();
    });
    document.querySelector("#open-chat").addEventListener("click", () => openChat(chatUrl.value));
    document.querySelector("#open-chat-demo").addEventListener("click", () => openChat(`/chat?demo=1${sideOption()}`));

    function showChatUrl() {
      chatUrl.value = `${window.location.origin}${chatPath}${sideOption()}`;
    }

    function sideOption() {
      return chatSide.value === "right" ? "&side=right" : "";
    }

    function openChat(url) {
      window.open(url, "live-chat-stream", "width=1280,height=720");
    }
  }

  function initFixturePanel() {
    if (!fixtureItems || !window.LiveCommentDecorator) {
      return;
    }

    const decorateFixture = (root) =>
      window.LiveCommentDecorator.decorateTree(root, {
        postComment: (comment) => postJson("/api/comments/show", comment),
      });

    decorateFixture(fixtureItems);

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            decorateFixture(node);
          }
        }
      }
    });
    observer.observe(fixtureItems, { childList: true });

    const samples = [
      ["@NewPersian", "پیام تازه از MutationObserver"],
      ["New English", "A newly appended chat row receives its Show button."],
      ["Emoji Test", "Hearts, stars, and faces ❤️ ⭐ 🙂"],
    ];
    let sampleIndex = 0;

    addFixtureMessageButton.addEventListener("click", () => {
      const sample = samples[sampleIndex % samples.length];
      sampleIndex += 1;

      const row = document.createElement("yt-live-chat-text-message-renderer");
      row.innerHTML = `
        <yt-img-shadow id="author-photo">
          <img alt="" src="/assets/fixture-avatar.svg">
        </yt-img-shadow>
        <div id="content">
          <span id="timestamp">now</span>
          <yt-live-chat-author-chip>
            <span id="author-name" dir="auto"></span>
          </yt-live-chat-author-chip>
          <div id="before-content-buttons"></div>
          <span id="message-container">
            <span id="message" dir="auto"></span>
          </span>
        </div>
      `;
      row.querySelector("#author-name").textContent = sample[0];
      row.querySelector("#message").textContent = sample[1];
      fixtureItems.appendChild(row);
    });
  }

  function renderPreview(comment) {
    previewCard.classList.toggle("is-empty", !comment);
    previewCard.classList.toggle("is-manual", Boolean(comment && comment.manual));
    previewAuthor.textContent = comment ? comment.authorName : "No comment selected";
    previewMessage.textContent = comment ? comment.message : "";
    previewAvatar.textContent = "";

    if (!comment) {
      previewAvatar.textContent = "-";
      return;
    }

    if (comment.manual) {
      previewAuthor.textContent = "Manual message";
      return;
    }

    if (comment.avatarUrl) {
      const image = document.createElement("img");
      image.alt = "";
      image.src = comment.avatarUrl;
      previewAvatar.appendChild(image);
    } else {
      previewAvatar.textContent = initialsFor(comment.authorName);
    }
  }

  function initialsFor(name) {
    return Array.from(String(name || "?").trim()).slice(0, 2).join("").toUpperCase();
  }

  function setConnection(state) {
    connectionStatus.classList.toggle("is-online", state === "online");
    connectionStatus.classList.toggle("is-offline", state === "offline");
    connectionLabel.textContent = state === "online" ? "Connected" : "Offline";
  }

  function setManualStatus(message, isError) {
    setStatus(manualStatus, message, isError);
  }

  function setStatus(line, message, isError) {
    line.textContent = message;
    line.classList.toggle("is-error", isError);
  }

  function copyOnClick(button, getText) {
    button.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(await getText());
        flashButton(button, "Copied");
      } catch {
        flashButton(button, "Copy failed");
      }
    });
  }

  function flashButton(button, text) {
    const original = button.textContent;
    button.textContent = text;
    setTimeout(() => {
      button.textContent = original;
    }, 900);
  }
})();
