/**
 * SlackStreamer — progressively updates a Slack message with streaming text.
 *
 * Constraints:
 * - If accumulated text exceeds CHAR_LIMIT (2000), finalize current message and open a new one.
 * - If a single message has been streaming for more than TIME_LIMIT (60s), same behavior.
 * - Uses chat.update with throttle to avoid rate limits (~300ms between updates).
 */

import type { WebClient } from "@slack/web-api";

const CHAR_LIMIT = 2000;
const TIME_LIMIT_MS = 60_000;
const UPDATE_INTERVAL_MS = 300;

export class SlackStreamer {
  private client: WebClient;
  private channel: string;
  private threadTs: string;

  // Current message state
  private currentTs: string | null = null;
  private currentText = "";
  private messageStartedAt = 0;
  private pendingUpdate = false;
  private updateTimer: ReturnType<typeof setTimeout> | null = null;
  private lastUpdateAt = 0;

  // All finalized message timestamps
  private allMessages: string[] = [];
  private cursor = "▌";

  constructor(client: WebClient, channel: string, threadTs: string) {
    this.client = client;
    this.channel = channel;
    this.threadTs = threadTs;
  }

  /** Start a new Slack message for streaming */
  private async openNewMessage(): Promise<void> {
    // Finalize previous message (remove cursor)
    if (this.currentTs && this.currentText) {
      await this.doUpdate(this.currentText);
    }

    const result = await this.client.chat.postMessage({
      channel: this.channel,
      thread_ts: this.threadTs,
      text: this.cursor,
    });
    this.currentTs = result.ts!;
    this.currentText = "";
    this.messageStartedAt = Date.now();
    this.allMessages.push(this.currentTs);
  }

  /** Append a text chunk from the stream */
  async append(chunk: string): Promise<void> {
    // Open first message if needed
    if (!this.currentTs) {
      await this.openNewMessage();
    }

    const wouldExceed = (this.currentText + chunk).length > CHAR_LIMIT;
    const timeExceeded = Date.now() - this.messageStartedAt > TIME_LIMIT_MS;

    if (wouldExceed || timeExceeded) {
      // Finalize current and start new
      if (this.updateTimer) {
        clearTimeout(this.updateTimer);
        this.updateTimer = null;
      }
      await this.doUpdate(this.currentText);
      await this.openNewMessage();
    }

    this.currentText += chunk;
    this.scheduleUpdate();
  }

  /** Post a standalone message (for tool execution notices etc.) */
  async postStatus(text: string): Promise<void> {
    // Finalize current streaming message first
    if (this.currentTs && this.currentText) {
      if (this.updateTimer) {
        clearTimeout(this.updateTimer);
        this.updateTimer = null;
      }
      await this.doUpdate(this.currentText);
      this.currentTs = null;
      this.currentText = "";
    }

    await this.client.chat.postMessage({
      channel: this.channel,
      thread_ts: this.threadTs,
      text,
    });
  }

  /** Finalize: remove cursor, flush any pending update */
  async finalize(): Promise<void> {
    if (this.updateTimer) {
      clearTimeout(this.updateTimer);
      this.updateTimer = null;
    }
    if (this.currentTs) {
      const finalText = this.currentText || "_(empty)_";
      await this.doUpdate(finalText);
    }
  }

  private scheduleUpdate(): void {
    if (this.pendingUpdate) return;
    const elapsed = Date.now() - this.lastUpdateAt;
    const delay = Math.max(0, UPDATE_INTERVAL_MS - elapsed);
    this.pendingUpdate = true;
    this.updateTimer = setTimeout(async () => {
      this.pendingUpdate = false;
      await this.doUpdate(this.currentText + this.cursor);
    }, delay);
  }

  private async doUpdate(text: string): Promise<void> {
    if (!this.currentTs) return;
    try {
      await this.client.chat.update({
        channel: this.channel,
        ts: this.currentTs,
        text,
      });
      this.lastUpdateAt = Date.now();
    } catch (e: any) {
      // Rate limited — back off silently
      if (e?.data?.error === "ratelimited") {
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }
}
