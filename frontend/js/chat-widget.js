 (function () {
  if (document.getElementById("tag-widget-host")) return;

  const WEBHOOK_URL = "/.netlify/functions/chat";
  const SESSION_ID = "tag-session-" + Math.random().toString(36).substring(2, 10);
  const chatHistory = [];

  const host = document.createElement("div");
  host.id = "tag-widget-host";
  host.style.cssText = "all:initial; position:fixed; bottom:0; right:0; z-index:2147483647;";
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  shadow.innerHTML = `
    <style>
      :host {
        all: initial;
        font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      }
      * {
        box-sizing: border-box;
        margin: 0;
        padding: 0;
        font-family: inherit;
      }
      .toggle-btn {
        position: fixed;
        bottom: 24px;
        right: 24px;
        width: 58px;
        height: 58px;
        border-radius: 50%;
        background: #131620;
        border: 2px solid #d4af37;
        color: #d4af37;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
        transition: transform 0.2s ease, box-shadow 0.2s ease;
      }
      .toggle-btn:hover {
        transform: scale(1.06);
        box-shadow: 0 12px 34px rgba(212, 175, 55, 0.28);
      }
      .chat-box {
        position: fixed;
        bottom: 94px;
        right: 24px;
        width: 375px;
        max-width: calc(100vw - 32px);
        height: 510px;
        max-height: calc(100vh - 120px);
        background: #0d0f17;
        border: 1px solid rgba(212, 175, 55, 0.42);
        border-radius: 18px;
        display: none;
        flex-direction: column;
        overflow: hidden;
        box-shadow: 0 24px 60px rgba(0, 0, 0, 0.88);
      }
      .chat-box.open {
        display: flex;
      }
      .header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        background: linear-gradient(180deg, #181c29 0%, #12151f 100%);
        border-bottom: 1px solid rgba(212, 175, 55, 0.25);
        flex-shrink: 0;
      }
      .header-left {
        display: flex;
        align-items: center;
        gap: 10px;
      }
      .badge {
        background: linear-gradient(135deg, #e5be46, #b89225);
        color: #090a0f;
        font-weight: 800;
        font-size: 11px;
        padding: 6px 9px;
        border-radius: 8px;
        letter-spacing: 0.5px;
      }
      .title {
        font-size: 14px;
        font-weight: 700;
        color: #ffffff;
        line-height: 1.2;
      }
      .status {
        font-size: 11px;
        color: #22c55e;
        margin-top: 3px;
      }
      .close-btn {
        background: rgba(255, 255, 255, 0.08);
        border: none;
        color: #d1d5db;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        font-size: 18px;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
      }
      .close-btn:hover {
        background: rgba(255, 255, 255, 0.16);
        color: #ffffff;
      }
      .messages {
        flex: 1;
        padding: 16px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 11px;
      }
      .messages::-webkit-scrollbar {
        width: 5px;
      }
      .messages::-webkit-scrollbar-thumb {
        background: rgba(212, 175, 55, 0.3);
        border-radius: 10px;
      }
      .msg {
        max-width: 84%;
        padding: 10px 14px;
        font-size: 13px;
        line-height: 1.5;
        white-space: pre-wrap;
        word-wrap: break-word;
      }
      .msg.bot {
        align-self: flex-start;
        background: #181c29;
        color: #f3f4f6;
        border: 1px solid rgba(255, 255, 255, 0.08);
        border-radius: 14px 14px 14px 4px;
      }
      .msg.user {
        align-self: flex-end;
        background: linear-gradient(135deg, #e5be46, #c99e28);
        color: #090a0f;
        font-weight: 600;
        border-radius: 14px 14px 4px 14px;
      }
      .quick-replies {
        padding: 9px 12px;
        display: flex;
        gap: 6px;
        flex-wrap: wrap;
        border-top: 1px solid rgba(255, 255, 255, 0.07);
        background: #11141e;
        flex-shrink: 0;
      }
      .quick-btn {
        background: #1b2030;
        color: #e5e7eb;
        border: 1px solid rgba(212, 175, 55, 0.35);
        border-radius: 999px;
        padding: 6px 11px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .quick-btn:hover {
        background: rgba(212, 175, 55, 0.2);
        border-color: #d4af37;
        color: #ffffff;
      }
      .input-wrap {
        padding: 11px 12px;
        background: #151924;
        border-top: 1px solid rgba(255, 255, 255, 0.08);
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .chat-input {
        flex: 1;
        min-width: 0;
        background: #090b10;
        border: 1px solid rgba(212, 175, 55, 0.3);
        border-radius: 10px;
        padding: 10px 12px;
        color: #ffffff;
        font-size: 13px;
        outline: none;
        height: 40px;
      }
      .chat-input:focus {
        border-color: #d4af37;
      }
      .send-btn {
        background: linear-gradient(135deg, #e5be46, #c99e28);
        color: #090a0f;
        border: none;
        border-radius: 10px;
        padding: 0 16px;
        height: 40px;
        font-weight: 700;
        font-size: 13px;
        cursor: pointer;
        flex-shrink: 0;
      }
      .send-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }
    </style>

    <button class="toggle-btn" id="toggleBtn" title="Chat with AI Support">
      <svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24">
        <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
      </svg>
    </button>

    <div class="chat-box" id="chatBox">
      <div class="header">
        <div class="header-left">
          <span class="badge">TAG</span>
          <div>
            <div class="title">The Assets Gallery</div>
            <div class="status">● AI Sales & Support Online</div>
          </div>
        </div>
        <button class="close-btn" id="closeBtn">&times;</button>
      </div>

      <div class="messages" id="messages">
        <div class="msg bot">Assalam-o-Alaikum! Welcome to The Assets Gallery. Aap mujhse 3D car wall frames ki specs, stock, delivery, ya 50+ bulk orders ke baray mein kuch bhi pooch sakte hain!</div>
      </div>

      <div class="quick-replies">
        <button class="quick-btn" data-msg="3D car frames ka stock aur prices bata dein">Frames & Stock</button>
        <button class="quick-btn" data-msg="Mujhe 40 frames chahiye">Bulk Inquiry (40 pcs)</button>
        <button class="quick-btn" data-msg="Mera order track karna hai">Track Order</button>
      </div>

      <div class="input-wrap">
        <input class="chat-input" id="chatInput" type="text" placeholder="Ask about frames, bulk rates, or orders..." />
        <button class="send-btn" id="sendBtn">Send</button>
      </div>
    </div>
  `;

  const toggleBtn = shadow.getElementById("toggleBtn");
  const chatBox = shadow.getElementById("chatBox");
  const closeBtn = shadow.getElementById("closeBtn");
  const messagesEl = shadow.getElementById("messages");
  const inputEl = shadow.getElementById("chatInput");
  const sendBtn = shadow.getElementById("sendBtn");

  toggleBtn.addEventListener("click", () => chatBox.classList.toggle("open"));
  closeBtn.addEventListener("click", () => chatBox.classList.remove("open"));

  function addMessage(text, sender) {
    const div = document.createElement("div");
    div.className = "msg " + sender;
    div.textContent = text;
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  async function sendMessage(text) {
    const clean = (text || "").trim();
    if (!clean) return;

    addMessage(clean, "user");
    inputEl.value = "";
    sendBtn.disabled = true;

    const typingEl = addMessage("Typing...", "bot");

    try {
      const res = await fetch(WEBHOOK_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chatInput: clean,
          sessionId: SESSION_ID,
          history: chatHistory,
        }),
      });

      const data = await res.json();
      const reply = data.output || "Koi jawab mosool nahi hua.";

      typingEl.textContent = reply;
      chatHistory.push({ role: "user", content: clean });
      chatHistory.push({ role: "assistant", content: reply });
    } catch (err) {
      typingEl.textContent = "Network issue — internet connection check karke dobara try karein.";
    } finally {
      sendBtn.disabled = false;
      inputEl.focus();
    }
  }

  sendBtn.addEventListener("click", () => sendMessage(inputEl.value));
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendMessage(inputEl.value);
  });

  shadow.querySelectorAll(".quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => sendMessage(btn.getAttribute("data-msg")));
  });
})();
