import type { App } from "@slack/bolt";
import { chatStream } from "./claude.js";
import { setCwd, clearSession, getSession } from "./session.js";
import { SlackStreamer } from "./stream.js";

const ALLOWED_USERS = process.env.ALLOWED_USERS
  ? process.env.ALLOWED_USERS.split(",").map((s) => s.trim())
  : [];

function isAllowed(userId: string): boolean {
  if (ALLOWED_USERS.length === 0) return true;
  return ALLOWED_USERS.includes(userId);
}

async function handleMessage(
  app: App,
  channel: string,
  userTs: string,
  threadTs: string,
  text: string
) {
  // Handle slash-like commands
  if (text.startsWith("/cd ")) {
    const newDir = text.slice(4).trim();
    const resolved = setCwd(threadTs, newDir);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `📂 Working directory: \`${resolved}\``,
    });
    return;
  }

  if (text === "/clear") {
    clearSession(threadTs);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: "🧹 Session cleared.",
    });
    return;
  }

  if (text === "/cwd") {
    const session = getSession(threadTs);
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `📂 Current directory: \`${session.cwd}\``,
    });
    return;
  }

  // Add thinking reaction
  try {
    await app.client.reactions.add({
      channel,
      timestamp: userTs,
      name: "hourglass_flowing_sand",
    });
  } catch {}

  const streamer = new SlackStreamer(app.client, channel, threadTs);

  try {
    await chatStream(threadTs, text, streamer);
    await streamer.finalize();

    try {
      await app.client.reactions.remove({
        channel,
        timestamp: userTs,
        name: "hourglass_flowing_sand",
      });
      await app.client.reactions.add({
        channel,
        timestamp: userTs,
        name: "white_check_mark",
      });
    } catch {}
  } catch (error: any) {
    console.error("Error:", error);
    await streamer.finalize();
    await app.client.chat.postMessage({
      channel,
      thread_ts: threadTs,
      text: `❌ Error: ${error.message || "Unknown error"}`,
    });
    try {
      await app.client.reactions.remove({
        channel,
        timestamp: userTs,
        name: "hourglass_flowing_sand",
      });
      await app.client.reactions.add({
        channel,
        timestamp: userTs,
        name: "x",
      });
    } catch {}
  }
}

export function registerHandlers(app: App) {
  app.event("message", async ({ event }) => {
    if (!("text" in event) || !event.text) return;
    if ("bot_id" in event && event.bot_id) return;
    if ("subtype" in event && event.subtype) return;

    const userId = event.user;
    if (!userId || !isAllowed(userId)) return;

    const isDM = event.channel_type === "im";
    if (!isDM) return;

    const text = event.text.trim();
    const threadTs = ("thread_ts" in event && event.thread_ts) || event.ts;

    await handleMessage(app, event.channel, event.ts, threadTs, text);
  });

  app.event("app_mention", async ({ event }) => {
    const userId = event.user;
    if (!isAllowed(userId)) return;

    const text = (event.text || "").replace(/<@[A-Z0-9]+>/g, "").trim();
    if (!text) return;

    const threadTs = event.thread_ts || event.ts;

    await handleMessage(app, event.channel, event.ts, threadTs, text);
  });
}
