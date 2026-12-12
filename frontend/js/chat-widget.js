(function () {
  const WEBHOOK_URL = "/.netlify/functions/chat";
  const SESSION_ID = "tag-session-" + Math.random().toString(36).substring(2, 10);
  const chatHistory = [];

  const style = document.createElement("style");
  style.textContent = `
    #tag-chat-toggle {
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
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
      z-index: 9999;
      transition: transform 0.2s ease;
    }
    #tag-chat-toggle:hover { transform: scale(1.06); }
    #tag-chat-box {
      position: fixed;
      bottom: 94px;
      right: 24px;
      width: 370px;
      max-width: calc(100vw - 32px);
      height: 500px;
      max-height: calc(100vh - 120px);
      background: #0e1017;
      border: 1px solid rgba(212, 175, 55, 0.35);
      border-radius: 16px;
      display: none;
      flex-direction: column;
      overflow: hidden;
      box-shadow: 0 20px 50px rgba(0, 0, 0, 0.75);
      font-family: 'Plus Jakarta Sans', sans-serif;
      z-index: 9999;
    }
    #tag-chat-box.open { display: flex; }
    .tag-chat-header {
      padding: 14px 16px;
      background: #151822;
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .tag-chat-title-wrap {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .tag-chat-badge {
      background: linear-gradient(135deg, #e5be46, #b89225);
      color: #090a0f;
      font-weight: 800;
      font-size: 11px;
      padding: 5px 8px;
      border-radius: 7px;
    }
    .tag-chat-title {
      font-size: 14px;
      font-weight: 700;
      color: #ffffff;
    }
    .tag-chat-status {
      font-size: 11px;
      color: #22c55e;
      margin-top: 2px;
    }
    #tag-chat-close {
      background: none;
      border: none;
      color: #9ca3af;
      font-size: 20px;
      cursor: pointer;
      line-height: 1;
    }
    #tag-chat-messages {
      flex: 1;
      padding: 14px;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .tag-msg {
      max-width: 82%;
      padding: 10px 13px;
      border-radius: 12px;
      font-size: 13px;
      line-height: 1.5;
      white-space: pre-wrap;
      word-wrap: break-word;
    }
    .tag-msg.bot {
      align-self: flex-start;
      background: #191d2b;
      color: #f3f4f6;
      border: 1px solid rgba(255, 255, 255, 0.06);
    }
    .tag-msg.user {
      align-self: flex-end;
      background: linear-gradient(135deg, #e5be46, #c99e28);
      color: #090a0f;
      font-weight: 600;
    }
    .tag-quick-replies {
      padding: 8px 12px;
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
      border-top: 1px solid rgba(255, 255, 255, 0.05);
      background: #11141d;
    }
    .tag-quick-btn {
      background: #1b2030;
      color: #e5e7eb;
      border: 1px solid rgba(212, 175, 55, 0.25);
      border-radius: 20px;
      padding: 5px 11px;
      font-size: 11.5px;
      cursor: pointer;
      transition: background 0.2s;
    }
    .tag-quick-btn:hover {
      background: rgba(212, 175, 55, 0.18);
      color: #fff;
    }
    .tag-chat-input-wrap {
      padding: 10px 12px;
      background: #151822;
      border-top: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      gap: 8px;
    }
    #tag-chat-input {
      flex: 1;
      background: #0b0d13;
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 10px;
      padding: 9px 12px;
      color: #ffffff;
      font-size: 13px;
      outline: none;
    }
    #tag-chat-input:focus { border-color: #d4af37; }
    #tag-chat-send {
      background: linear-gradient(135deg, #e5be46, #c99e28);
      color: #090a0f;
      border: none;
      border-radius: 10px;
      padding: 0 15px;
      font-weight: 700;
      font-size: 13px;
      cursor: pointer;
    }
    #tag-chat-send:disabled { opacity: 0.6; cursor: not-allowed; }
  `;
  document.head.appendChild(style);

  const toggleBtn = document.createElement("button");
  toggleBtn.id = "tag-chat-toggle";
  toggleBtn.title = "Chat with AI Support";
  toggleBtn.innerHTML = `<svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;

  const chatBox = document.createElement("div");
  chatBox.id = "tag-chat-box";
  chatBox.innerHTML = `
    <div class="tag-chat-header">
      <div class="tag-chat-title-wrap">
        <span class="tag-chat-badge">TAG</span>
        <div>
          <div class="tag-chat-title">The Assets Gallery</div>
          <div class="tag-chat-status">● AI Sales & Support Online</div>
        </div>
      </div>
      <button id="tag-chat-close">&times;</button>
    </div>
    <div id="tag-chat-messages">
      <div class="tag-msg bot">Assalam-o-Alaikum! Welcome to The Assets Gallery. Aap mujhse 3D car wall frames ki specs, stock, delivery, ya 50+ bulk orders ke baray mein kuch bhi pooch sakte hain!</div>
    </div>
    <div class="tag-quick-replies">
      <button class="tag-quick-btn" data-msg="3D car frames ka stock aur prices bata dein">Frames & Stock</button>
      <button class="tag-quick-btn" data-msg="Mujhe 40 frames chahiye">Bulk Inquiry (40 pcs)</button>
      <button class="tag-quick-btn" data-msg="Mera order track karna hai">Track Order</button>
    </div>
    <div class="tag-chat-input-wrap">
      <input id="tag-chat-input" type="text" placeholder="Ask about frames, bulk rates, or orders..." />
      <button id="tag-chat-send">Send</button>
    </div>
  `;

  document.body.appendChild(toggleBtn);
  document.body.appendChild(chatBox);

  const messagesEl = document.getElementById("tag-chat-messages");
  const inputEl = document.getElementById("tag-chat-input");
  const sendBtn = document.getElementById("tag-chat-send");

  toggleBtn.addEventListener("click", () => chatBox.classList.toggle("open"));
  document.getElementById("tag-chat-close").addEventListener("click", () => chatBox.classList.remove("open"));

  function addMessage(text, sender) {
    const div = document.createElement("div");
    div.className = "tag-msg " + sender;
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

  chatBox.querySelectorAll(".tag-quick-btn").forEach((btn) => {
    btn.addEventListener("click", () => sendMessage(btn.getAttribute("data-msg")));
  });
})();
