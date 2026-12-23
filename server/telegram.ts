// Telegram notices of what matters for security (a passkey added or removed).
// Optional: a file with TG_BOT_TOKEN=… and TG_CHAT_ID=… lines, and TG_TOPIC_ID=…
// for a topic of a group; without the file nothing is sent. Only ever talks to api.telegram.org.

import { readFileSync } from "node:fs";
import { CONFIG } from "./config.ts";

export function readTelegram(text: string): { token: string; chat: string; topic: number | null } | null {
  const get = (name: string) => new RegExp(`^(?:export\\s+)?${name}=["']?([^"'\\s]+)`, "m").exec(text)?.[1] ?? "";
  const token = get("TG_BOT_TOKEN");
  const chat = get("TG_CHAT_ID");
  return /^\d+:[\w-]+$/.test(token) && chat ? { token, chat, topic: Number(get("TG_TOPIC_ID")) || null } : null;
}

/** Sends and forgets: a notice that fails is logged, and stops nothing. */
export function notify(text: string): void {
  if (!CONFIG.telegramFile) return;
  void (async () => {
    const to = readTelegram(readFileSync(CONFIG.telegramFile, "utf8"));
    if (!to) return;
    const res = await fetch(`https://api.telegram.org/bot${to.token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: to.chat, text, ...(to.topic ? { message_thread_id: to.topic } : {}) }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.error(`telegram: HTTP ${res.status}`);
    // the error itself could carry the address, and the token with it
  })().catch((err) => console.error(`telegram: ${(err as Error).name}`));
}
