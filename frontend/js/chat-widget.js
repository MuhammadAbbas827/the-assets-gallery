 (function () {
  const WEBHOOK_URL = "/.netlify/functions/chat";
  const SESSION_ID = "tag-session-" + Math.random().toString(36).substring(2, 10);
  const chatHistory = [];

  const style = document.createElement("style");
  style.textContent = `
    #tag-chat-box, #tag-chat-box * {
      box-sizing: border-box !important;
      font-family: 'Plus Jakarta Sans', system-ui, -apple-system, sans-serif !important;
      letter-spacing: normal !important;
      text-transform: none !important;
    }
    #tag-chat-toggle {
      position: fixed !important;
      bottom: 24px !important;
      right: 24px !important;
      width: 58px !important;
      height: 58px !important;
      border-radius: 50% !important;
      background: #131620 !important;
      border: 2px solid #d4af37 !important;
      color: #d4af37 !important;
      cursor: pointer !important;
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65) !important;
      z-index: 99999 !important;
      padding: 0 !important;
      transition: transform 0.2s ease !important;
    }
    #tag-chat-toggle:hover {
      transform: scale(1.06) !important;
    }
    #tag-chat-box {
      position: fixed !important;
      bottom: 94px !important;
      right: 24px !important;
      width: 380px !important;
      max-width: calc(100vw - 32px) !important;
      height: 520px !important;
      max-height: calc(100vh - 120px) !important;
      background: #0d0f17 !important;
      border: 1px solid rgba(212, 175, 55, 0.45) !important;
      border-radius: 18px !important;
      display: none !important;
      flex-direction: column !important;
      overflow: hidden !important;
      box-shadow: 0 24px 60px rgba(0, 0, 0, 0.85) !important;
      z-index: 99999 !important;
    }
    #tag-chat-box.open {
      display: flex !important;
    }
    #tag-chat-box .tag-quick-btn:hover {
      background: rgba(212, 175, 55, 0.22) !important;
      border-color: #d4af37 !important;
      color: #ffffff !important;
    }
    #tag-chat-box #tag-chat-input:focus {
      border-color: #d4af37 !important;
    }
    #tag-chat-box #tag-chat-send:disabled {
      opacity: 0.6 !important;
      cursor: not-allowed !important;
    }
  `;
  document.head.appendChild(style);

  const toggleBtn = document.createElement("button");
  toggleBtn.id = "tag-chat-toggle";
  toggleBtn.title = "Chat with AI Support";
  toggleBtn.innerHTML = `<svg width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;

  const chatBox = document.createElement("div");
  chatBox.id = "tag-chat-box";
  chatBox.innerHTML = `
    <div style="display:flex !important; align-items:center !important; justify-content:space-between !important; padding:14px 16px !important; background:linear-gradient(180deg,#181c28 0%,#12151f 100%) !important; border-bottom:1px solid rgba(212,175,55,0.25) !important; flex-shrink:0 !important;">
      <div style="display:flex !important; align-items:center !important; gap:10px !important;">
        <span style="display:inline-flex !important; align-items:center !important; justify-content:center !important; background:linear-gradient(135deg,#e5be46,#b89225) !important; color:#090a0f !important; font-weight:800 !important; font-size:11px !important; padding:6px 9px !important; border-radius:8px !important; line-height:1 !important;">TAG</span>
        <div style="display:flex !important; flex-direction:column !important;">
          <span style="font-size:14px !important; font-weight:700 !important; color:#ffffff !important; line-height:1.2 !important;">The Assets Gallery</span>
          <span style="font-size:11px !important; color:#22c55e !important; margin-top:3px !important; line-height:1.2 !important;">● AI Sales & Support Online</span>
        </div>
      </div>
      <button id="tag-chat-close" style="background:rgba(255,255,255,0.07) !important; border:none !important; color:#d1d5db !important; width:28px !important; height:28px !important; border-radius:50% !important; font-size:18px !important; cursor:pointer !important; display:flex !important; align-items:center !important; justify-content:center !important; padding:0 !important; line-height:1 !important;">&times;</button>
    </div>

    <div id="tag-chat-messages" style="flex:1 1 auto !important; padding:16px !important; overflow-y:auto !important; display:flex !important; flex-direction:column !important; gap:12px !important; background:#0d0f17 !important;">
      <div style="align-self:flex-start !important; max-width:84% !important; padding:11px 14px !important; border-radius:14px 14px 14px 4px !important; background:#181c29 !important; color:#f3f4f6 !important; border:1px solid rgba(255,255,255,0.08) !important; font-size:13px !important; line-height:1.55 !important; white-space:pre-wrap !important; word-wrap:break-word !important;">Assalam-o-Alaikum! Welcome to The Assets Gallery. Aap mujhse 3D car wall frames ki specs, stock, delivery, ya 50+ bulk orders ke baray mein kuch bhi pooch sakte hain!</div>
    </div>

    <div style="padding:10px 12px !important; display:flex !important; gap:6px !important; flex-wrap:wrap !important; border-top:1px solid rgba(255,255,255,0.07) !important; background:#11141e !important; flex-shrink:0 !important;">
      <button class="tag-quick-btn" data-msg="3D car frames ka stock aur prices bata dein" style="background:#1b2030 !important; color:#e5e7eb !important; border:1px solid rgba(212,175,55,0.35) !important; border-radius:999px !important; padding:6px 12px !important; font-size:11.5px !important; font-weight:500 !important; cursor:pointer !important; line-height:1.2 !important;">Frames & Stock</button>
      <button class="tag-quick-btn" data-msg="Mujhe 40 frames chahiye" style="background:#1b2030 !important; color:#e5e7eb !important; border:1px solid rgba(212,175,55,0.35) !important; border-radius:999px !important; padding:6px 12px !important; font-size:11.5px !important; font-weight:500 !important; cursor:pointer !important; line-height:1.2 !important;">Bulk Inquiry (40 pcs)</button>
      <button class="tag-quick-btn" data-msg="Mera order track karna hai" style="background:#1b2030 !important; color:#e5e7eb !important; border:1px solid rgba(212,175,55,0.35) !important; border-radius:999px !important; padding:6px 12px !important; font-size:11.5px !important; font-weight:500 !important; cursor:pointer !important; line-height:1.2 !important;">Track Order</button>
    </div>

    <div style="padding:11px 12px !important; background:#151924 !important; border-top:1px solid rgba(255,255,255,0.08) !important; display:flex !important; align-items:center !important; gap:8px !important; flex-shrink:0 !important;">
      <input id="tag-chat-input" type="text" placeholder="Ask about frames, bulk rates, or orders..." style="flex:1 1 auto !important; min-width:0 !important; background:#090b10 !important; border:1px solid rgba(212,175,55,0.3) !important; border-radius:10px !important; padding:10px 12px !important; color:#ffffff !important; font-size:13px !important; outline:none !important; height:40px !important;" />
      <button id="tag-chat-send" style="background:linear-gradient(135deg,#e5be46,#c99e28) !important; color:#090a0f !important; border:none !important; border-radius:10px !important; padding:0 16px !important; height:40px !important; font-weight:700 !important; font-size:13px !important; cursor:pointer !important; flex-shrink:0 !important;">Send</button>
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
    if (sender === "user") {
      div.style.cssText =
        "align-self:flex-end !important; max-width:84% !important; padding:11px 14px !important; border-radius:14px 14px 4px 14px !important; background:linear-gradient(135deg,#e5be46,#c99e28) !important; color:#090a0f !important; font-weight:600 !important; font-size:13px !important; line-height:1.5 !important; white-space:pre-wrap !important; word-wrap:break-word !important;";
    } else {
      div.style.cssText =
        "align-self:flex-start !important; max-width:84% !important; padding:11px 14px !important; border-radius:14px 14px 14px 4px !important; background:#181c29 !important; color:#f3f4f6 !important; border:1px solid rgba(255,255,255,0.08) !important; font-size:13px !important; line-height:1.55 !important; white-space:pre-wrap !important; word-wrap:break-word !important;";
    }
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
