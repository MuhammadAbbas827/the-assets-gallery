const serverless = require('serverless-http');
const app = require('../../backend/server-postgres');

// --- Proxy route for n8n AI Chatbot (bypasses CORS & LocalTunnel reminder) ---
if (typeof app !== "undefined") {
  app.post("/api/chat", async (req, res) => {
    try {
      const n8nRes = await fetch("https://twenty-experts-raise.loca.lt/webhook/assets-gallery-chat", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Bypass-Tunnel-Reminder": "true"
        },
        body: JSON.stringify(req.body || {})
      });
      const text = await n8nRes.text();
      try {
        res.status(n8nRes.status).json(JSON.parse(text));
      } catch {
        res.status(n8nRes.status).json({ output: text });
      }
    } catch (err) {
      res.status(502).json({ output: "n8n server se rabta nahi ho saka." });
    }
  });
}

exports.handler = serverless(app, {
  basePath: '/.netlify/functions/api'
});
