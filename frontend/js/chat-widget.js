 (function () {
  if (document.getElementById("tag-widget-host")) return;

  const WEBHOOK_URL = "/.netlify/functions/chat";
  const SESSION_ID = "tag-session-" + Math.random().toString(36).substring(2, 10);
  const chatHistory = [];

  const host = document.createElement("div");
  host.id = "tag-widget-host";
  document.body.appendChild(host);

  const shadow = host.attachShadow({ mode: "open" });

  // Floating Gold Toggle Button
  const toggleBtn = document.createElement("button");
  toggleBtn.title = "Chat with AI Support";
  Object.assign(toggleBtn.style, {
    position: "fixed",
    bottom: "24px",
    right: "24px",
    width: "58px",
    height: "58px",
    borderRadius: "50%",
    backgroundColor: "#131620",
    border: "2px solid #d4af37",
    color: "#d4af37",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    boxShadow: "0 10px 28px rgba(0, 0, 0, 0.75)",
    zIndex: "2147483647",
    padding: "0",
    outline: "none",
  });
  toggleBtn.innerHTML = `<svg width="24" height="24" fill="none" stroke="#d4af37" stroke-width="2" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path></svg>`;

  // Main Chat Window
  const chatBox = document.createElement("div");
  Object.assign(chatBox.style, {
    position: "fixed",
    bottom: "94px",
    right: "24px",
    width: "375px",
    maxWidth: "calc(100vw - 32px)",
    height: "510px",
    maxHeight: "calc(100vh - 120px)",
    backgroundColor: "#0d0f17",
    border: "1px solid rgba(212, 175, 55, 0.45)",
    borderRadius: "18px",
    display: "none",
    flexDirection: "column",
    overflow: "hidden",
    boxShadow: "0 24px 60px rgba(0, 0, 0, 0.9)",
    fontFamily: "'Manrope', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif",
    zIndex: "2147483647",
    boxSizing: "border-box",
  });

  // Header
  const header = document.createElement("div");
  Object.assign(header.style, {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: "14px 16px",
    background: "linear-gradient(180deg, #181c29 0%, #12151f 100%)",
    borderBottom: "1px solid rgba(212, 175, 55, 0.28)",
    flexShrink: "0",
  });

  const headerLeft = document.createElement("div");
  Object.assign(headerLeft.style, {
    display: "flex",
    alignItems: "center",
    gap: "10px",
  });

  const badge = document.createElement("span");
  badge.textContent = "TAG";
  Object.assign(badge.style, {
    background: "linear-gradient(135deg, #e5be46, #b89225)",
    color: "#090a0f",
    fontWeight: "800",
    fontSize: "11px",
    padding: "6px 9px",
    borderRadius: "8px",
    letterSpacing: "0.5px",
  });

  const titleWrap = document.createElement("div");
  const titleEl = document.createElement("div");
  titleEl.textContent = "The Assets Gallery";
  Object.assign(titleEl.style, {
    fontSize: "14px",
    fontWeight: "700",
    color: "#ffffff",
    lineHeight: "1.2",
  });

  const statusEl = document.createElement("div");
  statusEl.textContent = "● AI Sales & Support Online";
  Object.assign(statusEl.style, {
    fontSize: "11px",
    color: "#22c55e",
    marginTop: "3px",
  });

  titleWrap.appendChild(titleEl);
  titleWrap.appendChild(statusEl);
  headerLeft.appendChild(badge);
  headerLeft.appendChild(titleWrap);

  const closeBtn = document.createElement("button");
  closeBtn.innerHTML = "&times;";
  Object.assign(closeBtn.style, {
    backgroundColor: "rgba(255, 255, 255, 0.08)",
    border: "none",
    color: "#d1d5db",
    width: "28px",
    height: "28px",
    borderRadius: "50%",
    fontSize: "18px",
    cursor: "pointer",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    padding: "0",
  });

  header.appendChild(headerLeft);
  header.appendChild(closeBtn);

  // Messages Area
  const messagesEl = document.createElement("div");
  Object.assign(messagesEl.style, {
    flex: "1",
    padding: "16px",
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    gap: "11px",
    backgroundColor: "#0d0f17",
  });

  function addMessage(text, sender) {
    const div = document.createElement("div");
    div.textContent = text;
    Object.assign(div.style, {
      maxWidth: "84%",
      padding: "10px 14px",
      fontSize: "13px",
      lineHeight: "1.5",
      whiteSpace: "pre-wrap",
      wordWrap: "break-word",
      alignSelf: sender === "user" ? "flex-end" : "flex-start",
      background: sender === "user" ? "linear-gradient(135deg, #e5be46, #c99e28)" : "#181c29",
      color: sender === "user" ? "#090a0f" : "#f3f4f6",
      fontWeight: sender === "user" ? "600" : "400",
      border: sender === "user" ? "none" : "1px solid rgba(255, 255, 255, 0.08)",
      borderRadius: sender === "user" ? "14px 14px 4px 14px" : "14px 14px 14px 4px",
    });
    messagesEl.appendChild(div);
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return div;
  }

  addMessage(
    "Assalam-o-Alaikum! Welcome to The Assets Gallery. Aap mujhse 3D car wall frames ki specs, stock, delivery, ya 50+ bulk orders ke baray mein kuch bhi pooch sakte hain!",
    "bot"
  );

  // Quick Replies Bar
  const quickBar = document.createElement("div");
  Object.assign(quickBar.style, {
    padding: "9px 12px",
    display: "flex",
    gap: "6px",
    flexWrap: "wrap",
    borderTop: "1px solid rgba(255, 255, 255, 0.07)",
    backgroundColor: "#11141e",
    flexShrink: "0",
  });

  const quickItems = [
    { label: "Frames & Stock", msg: "3D car frames ka stock aur prices bata dein" },
    { label: "Bulk Inquiry (40 pcs)", msg: "Mujhe 40 frames chahiye" },
    { label: "Track Order", msg: "Mera order track karna hai" },
  ];

  quickItems.forEach((item) => {
    const btn = document.createElement("button");
    btn.textContent = item.label;
    Object.assign(btn.style, {
      backgroundColor: "#1b2030",
      color: "#e5e7eb",
      border: "1px solid rgba(212, 175, 55, 0.38)",
      borderRadius: "999px",
      padding: "6px 11px",
      fontSize: "11.5px",
      fontWeight: "500",
      cursor: "pointer",
    });
    btn.addEventListener("click", () => sendMessage(item.msg));
    quickBar.appendChild(btn);
  });

  // Input Bar
  const inputWrap = document.createElement("div");
  Object.assign(inputWrap.style, {
    padding: "11px 12px",
    backgroundColor: "#151924",
    borderTop: "1px solid rgba(255, 255, 255, 0.08)",
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexShrink: "0",
  });

  const inputEl = document.createElement("input");
  inputEl.type = "text";
  inputEl.placeholder = "Ask about frames, bulk rates, or orders...";
  Object.assign(inputEl.style, {
    flex: "1",
    minWidth: "0",
    backgroundColor: "#090b10",
    border: "1px solid rgba(212, 175, 55, 0.35)",
    borderRadius: "10px",
    padding: "10px 12px",
    color: "#ffffff",
    fontSize: "13px",
    outline: "none",
    height: "40px",
    boxSizing: "border-box",
  });

  const sendBtn = document.createElement("button");
  sendBtn.textContent = "Send";
  Object.assign(sendBtn.style, {
    background: "linear-gradient(135deg, #e5be46, #c99e28)",
    color: "#090a0f",
    border: "none",
    borderRadius: "10px",
    padding: "0 16px",
    height: "40px",
    fontWeight: "700",
    fontSize: "13px",
    cursor: "pointer",
    flexShrink: "0",
  });

  inputWrap.appendChild(inputEl);
  inputWrap.appendChild(sendBtn);

  chatBox.appendChild(header);
  chatBox.appendChild(messagesEl);
  chatBox.appendChild(quickBar);
  chatBox.appendChild(inputWrap);

  shadow.appendChild(toggleBtn);
  shadow.appendChild(chatBox);

  let isOpen = false;
  toggleBtn.addEventListener("click", () => {
    isOpen = !isOpen;
    chatBox.style.display = isOpen ? "flex" : "none";
  });
  closeBtn.addEventListener("click", () => {
    isOpen = false;
    chatBox.style.display = "none";
  });

  async function sendMessage(text) {
    const clean = (text || "").trim();
    if (!clean) return;

    addMessage(clean, "user");
    inputEl.value = "";
    sendBtn.disabled = true;
    sendBtn.style.opacity = "0.6";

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
      sendBtn.style.opacity = "1";
      inputEl.focus();
    }
  }

  sendBtn.addEventListener("click", () => sendMessage(inputEl.value));
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendMessage(inputEl.value);
  });
})();
