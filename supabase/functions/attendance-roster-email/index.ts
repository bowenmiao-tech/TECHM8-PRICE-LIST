// Emails staff whose published roster changed since their last roster email.
// Called by schedule-admin.html with the admin session; mail goes out through the website project's relay.
type JsonRecord = Record<string, unknown>;

const RELAY_URL = "https://fwlronvmgqzkleofriis.supabase.co/functions/v1/staff-roster-email-relay";
const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-admin-session",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: JsonRecord, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

async function callRpc(name: string, payload: JsonRecord): Promise<unknown> {
  const url = Deno.env.get("SUPABASE_URL") || "";
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || "";
  const response = await fetch(`${url}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify(payload),
  });
  const text = await response.text();
  const body = text ? JSON.parse(text) : null;
  if (!response.ok) throw new Error(String(body?.message || "Roster request failed."));
  return body;
}

Deno.serve(async (request) => {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (request.method !== "POST") return jsonResponse({ ok: false, message: "Method not allowed." }, 405);
  const sessionToken = request.headers.get("x-admin-session") || "";
  if (!sessionToken) return jsonResponse({ ok: false, message: "Admin session is required." }, 401);

  try {
    const people = await callRpc("attendance_roster_mail", { session_token: sessionToken }) as (JsonRecord & { shifts: JsonRecord[] })[];
    const payload = await request.json().catch(() => undefined);
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return jsonResponse({ ok: false, message: "Invalid roster request." }, 400);
    }
    const ids = payload?.staff_ids;
    if (ids !== undefined && (!Array.isArray(ids) || !ids.every((id) => Number.isSafeInteger(id) && id >= 0))) {
      return jsonResponse({ ok: false, message: "Invalid roster recipients." }, 400);
    }
    const sent: string[] = [];
    const failed: string[] = [];
    // One at a time: the mail provider limits requests per second.
    for (const person of people) {
      if (ids && !ids.includes(person.staff_id)) continue;
      try {
        const response = await fetch(RELAY_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Techm8-Relay-Secret": Deno.env.get("STAFF_RESET_RELAY_SECRET") || "",
          },
          body: JSON.stringify({ to: person.email, staffName: person.name, shifts: person.shifts.slice(0, 100), more: person.shifts.length > 100, version: `${person.staff_id}-${person.changed_at}` }),
        });
        if (!response.ok) throw new Error(`relay ${response.status}`);
        await callRpc("attendance_roster_mailed", {
          session_token: sessionToken, target_staff_id: person.staff_id, sent_version: person.changed_at,
        });
        sent.push(String(person.name));
      } catch (error) {
        console.error("roster email failed", person.staff_id, error);
        failed.push(String(person.name));
      }
    }
    return jsonResponse({ ok: true, sent, failed });
  } catch (error) {
    console.error(error);
    const message = error instanceof Error ? error.message : "The roster emails could not be sent.";
    return jsonResponse({ ok: false, message }, /admin session/i.test(message) ? 401 : 500);
  }
});
