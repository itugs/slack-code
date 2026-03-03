/**
 * SlackStreamer — progressively updates a Slack message with streaming text.
 *
 * Features:
 * - Splits messages at CHAR_LIMIT (2000 characters)
 * - Enforces TIME_LIMIT (60 seconds) per message
 * - Throttles updates to avoid rate limits
 * - Robust error handling and retry logic
 * - Graceful degradation when Slack API fails
 */

import type { WebClient } from "@slack/web-api";

// Configuration
const CHAR_LIMIT = 2000;
const TIME_LIMIT_MS = 60_000; // 60 seconds
const UPDATE_INTERVAL_MS = 300; // 300ms between updates
const RETRY_DELAY_MS = 1000; // 1 second retry delay
const MAX_RETRIES = 3;

export interface StreamingStats {
  totalMessages: number;
  totalCharacters: number;
  updatesCount: number;
  errorsCount: number;
}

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

  // Message tracking
  private allMessages: string[] = [];
  private cursor = "▌";
  private stats: StreamingStats = {
    totalMessages: 0,
    totalCharacters: 0,
    updatesCount: 0,
    errorsCount: 0,
  };

  // Error handling
  private consecutiveErrors = 0;
  private isFinalized = false;

  constructor(client: WebClient, channel: string, threadTs: string) {
    if (!client) throw new Error("Slack client is required");
    if (!channel) throw new Error("Channel is required");
    if (!threadTs) throw new Error("Thread timestamp is required");

    this.client = client;
    this.channel = channel;
    this.threadTs = threadTs;

    console.log(`📡 SlackStreamer initialized for channel ${channel}, thread ${threadTs}`);
  }

  /** Start a new Slack message for streaming */
  private async openNewMessage(): Promise<void> {
    try {
      // Finalize previous message (remove cursor)
      if (this.currentTs && this.currentText) {
        await this.doUpdate(this.currentText, false);
      }

      console.log(`📝 Creating new message (${this.allMessages.length + 1})`);

      const result = await this.client.chat.postMessage({
        channel: this.channel,
        thread_ts: this.threadTs,
        text: this.cursor,
      });

      if (!result.ok || !result.ts) {
        throw new Error(`Failed to create message: ${result.error || "Unknown error"}`);
      }

      this.currentTs = result.ts;
      this.currentText = "";
      this.messageStartedAt = Date.now();
      this.allMessages.push(this.currentTs);
      this.stats.totalMessages++;
      this.consecutiveErrors = 0;

      console.log(`✅ New message created: ${this.currentTs}`);
    } catch (error) {
      console.error("❌ Failed to create new message:", error);
      this.stats.errorsCount++;
      this.consecutiveErrors++;
      throw error;
    }
  }

  /** Append a text chunk from the stream */
  async append(chunk: string): Promise<void> {
    if (this.isFinalized) {
      console.warn("⚠️ Attempted to append to finalized streamer");
      return;
    }

    if (!chunk) return;

    try {
      // Open first message if needed
      if (!this.currentTs) {
        await this.openNewMessage();
      }

      const wouldExceed = (this.currentText + chunk).length > CHAR_LIMIT;
      const timeExceeded = Date.now() - this.messageStartedAt > TIME_LIMIT_MS;

      if (wouldExceed || timeExceeded) {
        const reason = wouldExceed ? "character limit" : "time limit";
        console.log(`🔄 Starting new message due to ${reason}`);
        
        // Finalize current and start new
        if (this.updateTimer) {
          clearTimeout(this.updateTimer);
          this.updateTimer = null;
        }
        await this.doUpdate(this.currentText, false);
        await this.openNewMessage();
      }

      this.currentText += chunk;
      this.stats.totalCharacters += chunk.length;
      this.scheduleUpdate();
    } catch (error) {
      console.error("❌ Error appending chunk:", error);
      this.stats.errorsCount++;
      
      // If we can't append, try to at least finalize what we have
      if (this.consecutiveErrors >= MAX_RETRIES) {
        console.error("💀 Too many consecutive errors, finalizing...");
        await this.finalize();
      }
    }
  }

  /** Post a standalone message (for tool execution notices etc.) */
  async postStatus(text: string): Promise<void> {
    if (this.isFinalized) {
      console.warn("⚠️ Attempted to post status to finalized streamer");
      return;
    }

    try {
      // Finalize current streaming message first
      if (this.currentTs && this.currentText) {
        if (this.updateTimer) {
          clearTimeout(this.updateTimer);
          this.updateTimer = null;
        }
        await this.doUpdate(this.currentText, false);
        this.currentTs = null;
        this.currentText = "";
      }

      console.log(`📢 Posting status message: ${text.slice(0, 50)}...`);

      const result = await this.client.chat.postMessage({
        channel: this.channel,
        thread_ts: this.threadTs,
        text,
      });

      if (!result.ok) {
        throw new Error(`Failed to post status: ${result.error || "Unknown error"}`);
      }

      this.stats.totalMessages++;
      this.consecutiveErrors = 0;
    } catch (error) {
      console.error("❌ Error posting status:", error);
      this.stats.errorsCount++;
      this.consecutiveErrors++;
    }
  }

  /** Finalize: remove cursor, flush any pending update */
  async finalize(): Promise<void> {
    if (this.isFinalized) {
      console.warn("⚠️ Streamer already finalized");
      return;
    }

    console.log("🏁 Finalizing streamer...");
    this.isFinalized = true;

    try {
      if (this.updateTimer) {
        clearTimeout(this.updateTimer);
        this.updateTimer = null;
      }
      
      if (this.currentTs) {
        const finalText = this.currentText || "_(empty)_";
        await this.doUpdate(finalText, false);
      }

      console.log("✅ Streamer finalized successfully");
      console.log(`📊 Stats: ${this.stats.totalMessages} messages, ${this.stats.totalCharacters} chars, ${this.stats.updatesCount} updates, ${this.stats.errorsCount} errors`);
    } catch (error) {
      console.error("❌ Error during finalization:", error);
    }
  }

  /** Get streaming statistics */
  getStats(): StreamingStats {
    return { ...this.stats };
  }

  private scheduleUpdate(): void {
    if (this.pendingUpdate || this.isFinalized) return;
    
    const elapsed = Date.now() - this.lastUpdateAt;
    const delay = Math.max(0, UPDATE_INTERVAL_MS - elapsed);
    
    this.pendingUpdate = true;
    this.updateTimer = setTimeout(async () => {
      this.pendingUpdate = false;
      this.updateTimer = null;
      
      if (!this.isFinalized) {
        await this.doUpdate(this.currentText + this.cursor, true);
      }
    }, delay);
  }

  private async doUpdate(text: string, withCursor: boolean = true): Promise<void> {
    if (!this.currentTs || this.isFinalized) return;
    
    try {
      const updateText = withCursor && !text.endsWith(this.cursor) ? text + this.cursor : text;
      
      const result = await this.client.chat.update({
        channel: this.channel,
        ts: this.currentTs,
        text: updateText,
      });

      if (!result.ok) {
        throw new Error(`Failed to update message: ${result.error || "Unknown error"}`);
      }

      this.lastUpdateAt = Date.now();
      this.stats.updatesCount++;
      this.consecutiveErrors = 0;
    } catch (error: any) {
      console.error("❌ Error updating message:", error);
      this.stats.errorsCount++;
      this.consecutiveErrors++;

      // Handle rate limiting
      if (error?.data?.error === "ratelimited") {
        const retryAfter = error.data.retry_after || RETRY_DELAY_MS / 1000;
        console.log(`⏳ Rate limited, retrying in ${retryAfter}s`);
        await this.sleep(retryAfter * 1000);
        
        // Retry the update if we haven't exceeded max retries
        if (this.consecutiveErrors <= MAX_RETRIES) {
          await this.doUpdate(text, withCursor);
        }
      } else if (this.consecutiveErrors <= MAX_RETRIES) {
        // Retry other errors with exponential backoff
        const delay = RETRY_DELAY_MS * Math.pow(2, this.consecutiveErrors - 1);
        console.log(`🔄 Retrying update in ${delay}ms (attempt ${this.consecutiveErrors})`);
        await this.sleep(delay);
        await this.doUpdate(text, withCursor);
      }
    }
  }

  private sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}