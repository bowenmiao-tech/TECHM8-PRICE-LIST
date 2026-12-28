// Website project: sends one roster email. Only the staff project can call it (shared relay secret).
type JsonRecord = Record<string, unknown>;

function jsonResponse(body: JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#039;");
}

async function secretsMatch(provided: string, expected: string): Promise<boolean> {
  if (!provided || !expected) return false;
  const encoder = new TextEncoder();
  const [left, right] = (await Promise.all([provided, expected].map((value) =>
    crypto.subtle.digest("SHA-256", encoder.encode(value))))).map((hash) => new Uint8Array(hash));
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) difference |= left[index] ^ right[index];
  return difference === 0;
}

const dayText = (iso: string) => new Intl.DateTimeFormat("en-AU", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
  .format(new Date(`${iso}T00:00:00Z`));

Deno.serve(async (request) => {
  if (request.method !== "POST") return jsonResponse({ ok: false, message: "Method not allowed." }, 405);
  if (!(await secretsMatch(request.headers.get("X-Techm8-Relay-Secret") || "", Deno.env.get("STAFF_RESET_RELAY_SECRET") || ""))) {
    return jsonResponse({ ok: false, message: "Not authorized." }, 401);
  }
  const payload = await request.json().catch(() => null) as JsonRecord | null;
  const to = String(payload?.to || "").trim().toLowerCase();
  const name = String(payload?.staffName || "there").trim().slice(0, 120);
  const shifts = Array.isArray(payload?.shifts) ? payload.shifts as JsonRecord[] : null;
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to) || !shifts || shifts.length > 100
    || shifts.some((shift) => !/^\d{4}-\d\d-\d\d$/.test(String(shift?.date)) || !/^\d\d:\d\d$/.test(String(shift?.start)) || !/^\d\d:\d\d$/.test(String(shift?.end)))) {
    return jsonResponse({ ok: false, message: "Invalid roster email request." }, 400);
  }
  const apiKey = Deno.env.get("RESEND_API_KEY") || Deno.env.get("RESEND_API_KEY_BOOKING") || "";
  const from = Deno.env.get("STAFF_RESET_FROM") || Deno.env.get("POS_RECEIPT_FROM") || Deno.env.get("BOOKING_FROM_EMAIL") || "";
  if (!apiKey || !from) return jsonResponse({ ok: false, message: "Email delivery is unavailable." }, 503);

  const link = `${(Deno.env.get("STAFF_PORTAL_URL") || "https://oztechm8.com.au").replace(/\/+$/, "")}/my-roster.html`;
  const intro = shifts.length ? "Your roster has been published or changed. These are your upcoming shifts (Brisbane time):" : "Your roster has changed. You have no upcoming shifts at the moment.";
  const more = payload?.more ? " Open My roster for shifts beyond the first 100." : "";
  const cell = 'style="padding:9px 14px 9px 0;border-bottom:1px solid #e3eaed;vertical-align:top"';
  const rows = shifts.map((shift) => `<tr><td ${cell}><strong>${dayText(String(shift.date))}</strong></td><td ${cell}><strong>${shift.start}–${shift.end}</strong><br>${escapeHtml(String(shift.store || ""))}${shift.note ? `<br>${escapeHtml(String(shift.note))}` : ""}</td></tr>`).join("");
  const html = `<div style="font-family:Segoe UI,Helvetica,Arial,sans-serif;font-size:15px;color:#12262b;line-height:1.5">
  <p>Hi ${escapeHtml(name)},</p><p>${intro}${more}</p>
  <table style="border-collapse:collapse">${rows}</table>
  <p style="margin:24px 0"><a href="${escapeHtml(link)}" style="background:#0b4f58;color:#ffffff;text-decoration:none;padding:12px 22px;border-radius:8px;display:inline-block;font-weight:600">See my roster</a></p>
  <p style="color:#5d7176;font-size:13px">Sign in with your staff email and password. This email replaces earlier roster emails.</p>
</div>`;
  const text = [`Hi ${name},`, "", intro + more, "", ...shifts.map((shift) => `${dayText(String(shift.date))}  ${shift.start}-${shift.end}  ${shift.store || ""}${shift.note ? ` (${shift.note})` : ""}`),
    "", `See my roster: ${link}`, "This email replaces earlier roster emails."].join("\n");

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}`,
      ...(payload?.version ? { "Idempotency-Key": `roster-${payload.version}` } : {}) },
    body: JSON.stringify({ from, to: [to], subject: "Your TECHM8 roster", html, text }),
  });
  if (!response.ok) {
    console.error("roster relay provider failed", response.status, (await response.text().catch(() => "")).slice(0, 200));
    return jsonResponse({ ok: false, message: "Email delivery failed." }, 502);
  }
  return jsonResponse({ ok: true });
});
