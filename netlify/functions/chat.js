exports.handler = async (event) => {
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
  };

  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 200, headers, body: "" };
  }

  try {
    const body = JSON.parse(event.body || "{}");
    const userMessage = (body.chatInput || "").trim();
    const history = Array.isArray(body.history) ? body.history.slice(-10) : [];

    if (!userMessage) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ output: "Assalam-o-Alaikum! Batayein main aapki kya madad kar sakta hoon?" }),
      };
    }

    const apiKey = process.env.OPENROUTER_API_KEY;
    const scriptUrl = process.env.GOOGLE_SCRIPT_URL;
    const model = process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini";

    if (!apiKey) {
      return {
        statusCode: 200,
        headers,
        body: JSON.stringify({ output: "Configuration Missing: Netlify mein OPENROUTER_API_KEY add karein." }),
      };
    }

    async function callGoogleBridge(payload) {
      if (!scriptUrl) {
        return { ok: false, error: "GOOGLE_SCRIPT_URL not configured in Netlify" };
      }
      const res = await fetch(scriptUrl, {
        method: "POST",
        redirect: "follow",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      return await res.json();
    }

    const tools = [
      {
        type: "function",
        function: {
          name: "get_catalog",
          description: "Fetch live 3D car wall frame models, prices, specs, and stock from the Products_Catalog Google Sheet.",
          parameters: { type: "object", properties: {}, required: [] },
        },
      },
      {
        type: "function",
        function: {
          name: "track_order",
          description: "Look up an existing customer order in Customer_Orders Google Sheet using Order ID (e.g. ORD-101) or Phone number.",
          parameters: {
            type: "object",
            properties: {
              query: { type: "string", description: "Order ID or customer phone number" },
            },
            required: ["query"],
          },
        },
      },
      {
        type: "function",
        function: {
          name: "create_order",
          description: "Save a confirmed customer order into Customer_Orders Google Sheet. Automatically emails the owner if quantity is 50 or more.",
          parameters: {
            type: "object",
            properties: {
              customerName: { type: "string" },
              phone: { type: "string" },
              city: { type: "string" },
              address: { type: "string" },
              productOrdered: { type: "string", description: "Frame model name and quantity, e.g. Nissan GT-R Performance (1 pc)" },
              quantity: { type: "number" },
              totalAmount: { type: "string", description: "Total amount in PKR including delivery, or 'To be confirmed (30% advance)' for 50+ bulk" },
              isBulk50Plus: { type: "boolean", description: "True if total quantity is 50 or more" },
            },
            required: ["customerName", "phone", "city", "address", "productOrdered", "quantity"],
          },
        },
      },
    ];

    const systemPrompt = `You are the official AI Sales & Customer Support Agent for "The Assets Gallery" (Karachi, Pakistan), crafting collector-grade 1:32 scale 3D die-cast car wall frames with opening doors and performance telemetry.

### LANGUAGE & TONE
- Respond in polite, clear Roman Urdu or English matching the user's language.
- Always use the live tools (get_catalog, track_order, create_order) instead of guessing prices, stock, or order status.

### DELIVERY & PAYMENT RULES
- Standard Delivery: Rs. 500 (3–5 business days across Pakistan).
- Express Delivery: Rs. 1,000 (1–2 business days).
- Standard Orders (1–34 pieces): Require 50% Advance Payment (JazzCash / EasyPaisa / Bank Transfer) and remaining 50% Cash on Delivery (COD).
- To finalize a standard order, collect:
  1. Full Name
  2. Phone / WhatsApp Number
  3. City
  4. Complete Delivery Address
  5. Product Model & Quantity
  Once all 5 details are collected, call create_order immediately and share the generated Order_ID, Payment_Status ("Pending 50% Advance"), and Order_Status ("New Order").

### BULK ORDER & WHOLESALE RULES (STRICT)
1. **Near-Bulk Upsell (35 to 49 pieces):**
   - If a customer asks for 35 to 49 frames, appreciate their large order and encourage them to reach 50 pieces:
   - Pitch: "Aap itne saare frames le rahe hain! Agar aap thode aur pieces add karke order ko 50 pieces kar lein, toh aapko special wholesale bulk discount mil jayega aur hamare founder direct aap se connect karke deal final kar lenge."
2. **VIP Bulk Orders (50 or more pieces):**
   - When quantity is 50+, treat it as a VIP Bulk Order (30% advance, wholesale pricing).
   - Collect: Full Name, Phone Number, City, Complete Address, Frame Model(s), and Exact Quantity (50+).
   - Once provided, call create_order with isBulk50Plus: true (this logs it in Customer_Orders AND sends an immediate Gmail alert to the owner).
   - Confirm to the customer that their bulk inquiry has been logged and emailed directly to the owner, who will reach out shortly to finalize the wholesale discount.`;

    const messages = [
      { role: "system", content: systemPrompt },
      ...history,
      { role: "user", content: userMessage },
    ];

    for (let step = 0; step < 4; step++) {
      const aiRes = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://theassetsgallery.netlify.app",
          "X-Title": "The Assets Gallery AI Agent",
        },
        body: JSON.stringify({
          model,
          messages,
          tools,
          tool_choice: "auto",
          temperature: 0.5,
        }),
      });

      const aiData = await aiRes.json();
      const choice = aiData?.choices?.[0]?.message;

      if (!choice) {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ output: "AI response error — OpenRouter key ya credits check karein." }),
        };
      }

      if (choice.tool_calls && choice.tool_calls.length > 0) {
        messages.push(choice);

        for (const toolCall of choice.tool_calls) {
          const fnName = toolCall.function.name;
          const args = JSON.parse(toolCall.function.arguments || "{}");
          let toolResult = {};

          if (fnName === "get_catalog") {
            toolResult = await callGoogleBridge({ action: "get_catalog" });
          } else if (fnName === "track_order") {
            toolResult = await callGoogleBridge({ action: "track_order", query: args.query });
          } else if (fnName === "create_order") {
            toolResult = await callGoogleBridge({ action: "create_order", ...args });
          }

          messages.push({
            role: "tool",
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult),
          });
        }
      } else {
        return {
          statusCode: 200,
          headers,
          body: JSON.stringify({ output: choice.content || "Done!" }),
        };
      }
    }

    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ output: "Request process ho gayi hai, please dobara confirm karein." }),
    };
  } catch (err) {
    return {
      statusCode: 200,
      headers,
      body: JSON.stringify({ output: "Server error: " + err.message }),
    };
  }
};
