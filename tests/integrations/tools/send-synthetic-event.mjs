/* global process, console, fetch, URL, TextEncoder, ReadableStream */
/**
 * Manual-check sender for `sync-ingest`. Synthetic data only. It never prints the secret or
 * the signature.
 *
 * Environment (the secret is read ONLY from the environment, never from arguments):
 *   CLOSEBOOK_SYNC_SIGNING_SECRET   cbsk_...   (shown once by the app)
 *   CLOSEBOOK_SYNC_INGEST_URL       or --url
 *   CLOSEBOOK_SYNC_CONNECTION_ID    or --connection
 *   CLOSEBOOK_SYNC_KEY_VERSION      or --key-version (default 1)
 *
 * Re-running with the same arguments sends the same body, so the second run is a duplicate.
 *
 *   node tests/integrations/tools/send-synthetic-event.mjs
 *     [--type meeting|email|delete] [--event-id evt_demo_1001] [--id mtg_demo_8842]
 *     [--updated-at 2026-12-11T09:00:00Z] [--subject "..."] [--body-text "..."]
 *     [--host someone@x.example]          organizer / from (default mira.halvorsen@alderbrook.example)
 *     [--attendee someone@x.example]...   replaces the default external participants
 *     [--repeat 10]                       send N copies in parallel
 *     [--timestamp-offset -600]           sign with a shifted clock (expect 401)
 *     [--tamper]                          change one byte after signing (expect 401)
 *     [--pad-bytes 200000] [--chunked]    oversize / streamed body (expect 413 when > 131072)
 */
import { createHmac } from "node:crypto";
import { parseArgs } from "node:util";

const { values } = parseArgs({
  options: {
    url: { type: "string" },
    connection: { type: "string" },
    "key-version": { type: "string" },
    type: { type: "string", default: "meeting" },
    "event-id": { type: "string", default: "evt_demo_1001" },
    id: { type: "string" },
    "updated-at": { type: "string", default: "2026-12-11T09:00:00Z" },
    subject: { type: "string", default: "Fund III co-investment sync" },
    "body-text": { type: "string", default: "Agenda: allocation timing." },
    host: { type: "string", default: "mira.halvorsen@alderbrook.example" },
    attendee: { type: "string", multiple: true },
    repeat: { type: "string", default: "1" },
    "timestamp-offset": { type: "string", default: "0" },
    tamper: { type: "boolean", default: false },
    "pad-bytes": { type: "string" },
    chunked: { type: "boolean", default: false },
  },
});

function stop(message) {
  console.error(message);
  process.exit(1);
}

const secret = process.env.CLOSEBOOK_SYNC_SIGNING_SECRET ?? "";
const url = values.url ?? process.env.CLOSEBOOK_SYNC_INGEST_URL ?? "";
const connection = (values.connection ?? process.env.CLOSEBOOK_SYNC_CONNECTION_ID ?? "").toLowerCase();
const keyVersion = values["key-version"] ?? process.env.CLOSEBOOK_SYNC_KEY_VERSION ?? "1";

if (!secret.startsWith("cbsk_")) stop("Set CLOSEBOOK_SYNC_SIGNING_SECRET (cbsk_...).");
if (!url) stop("Set CLOSEBOOK_SYNC_INGEST_URL or pass --url.");
if (!connection) stop("Set CLOSEBOOK_SYNC_CONNECTION_ID or pass --connection.");
const target = new URL(url);
if (target.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(target.hostname)) {
  stop("The URL must use https (http is allowed for localhost only).");
}
if (!["meeting", "email", "delete"].includes(values.type)) stop("--type must be meeting, email or delete.");

const external = values.attendee ?? [
  "dana.whitfield@beaconendowment.example",
  "rafael.ortiz@solsticepension.example",
  "assistant@harborview-advisors.example",
];
const host = values.host;
if (![host, ...external].every((email) => email.trim().toLowerCase().endsWith(".example"))) {
  stop("Synthetic data only: every address must end in .example.");
}

const isEmail = values.type === "email";
const event =
  values.type === "delete"
    ? {
        schema_version: 1,
        event_id: values["event-id"],
        type: "communication.deleted",
        communication: { kind: "meeting", id: values.id ?? "mtg_demo_8842", updated_at: values["updated-at"] },
      }
    : {
        schema_version: 1,
        event_id: values["event-id"],
        type: "communication.upsert",
        communication: {
          kind: values.type,
          id: values.id ?? (isEmail ? "msg_demo_5501" : "mtg_demo_8842"),
          updated_at: values["updated-at"],
          subject: values.subject,
          body_text: values["body-text"],
          occurred_at: "2026-12-15T14:00:00Z",
          ...(isEmail ? {} : { ends_at: "2026-12-15T15:00:00Z" }),
          participants: [
            { email: host, role: isEmail ? "from" : "organizer" },
            ...external.map((email) => ({ email, role: isEmail ? "to" : "attendee" })),
          ],
        },
      };

let json = JSON.stringify(event);
const padTo = Number(values["pad-bytes"] ?? 0);
if (padTo > 0) json += " ".repeat(Math.max(0, padTo - new TextEncoder().encode(json).length));
const body = new TextEncoder().encode(json);

async function send(attempt) {
  const timestamp = String(Math.floor(Date.now() / 1000) + Number(values["timestamp-offset"]));
  const signature = createHmac("sha256", secret)
    .update(`v1:${timestamp}:${connection}:${keyVersion}:`)
    .update(body)
    .digest("hex");
  const sent = new Uint8Array(body);
  if (values.tamper) sent[sent.length - 2] ^= 1;

  const response = await fetch(target, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Closebook-Connection": connection,
      "X-Closebook-Key-Version": keyVersion,
      "X-Closebook-Timestamp": timestamp,
      "X-Closebook-Signature": `v1=${signature}`,
    },
    // A stream is sent with Transfer-Encoding: chunked (no Content-Length).
    body: values.chunked
      ? new ReadableStream({
          start(controller) {
            controller.enqueue(sent);
            controller.close();
          },
        })
      : sent,
    duplex: "half",
    redirect: "error",
  });
  console.log(`#${attempt} HTTP ${response.status} ${await response.text()}`);
}

const repeat = Math.min(Math.max(Number(values.repeat) || 1, 1), 50);
const settled = await Promise.allSettled(Array.from({ length: repeat }, (_, i) => send(i + 1)));
if (settled.some((result) => result.status === "rejected")) {
  stop("At least one request failed to complete (network error or connection closed).");
}
