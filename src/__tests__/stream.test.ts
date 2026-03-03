import { describe, it, expect, vi, beforeEach } from "vitest";
import { SlackStreamer } from "../stream.js";

function mockClient() {
  const messages: { action: string; text?: string; ts?: string }[] = [];
  let msgCounter = 0;
  return {
    messages,
    chat: {
      postMessage: vi.fn(async (opts: any) => {
        const ts = `msg-${++msgCounter}`;
        messages.push({ action: "post", text: opts.text, ts });
        return { ok: true, ts };
      }),
      update: vi.fn(async (opts: any) => {
        messages.push({ action: "update", text: opts.text, ts: opts.ts });
        return { ok: true };
      }),
    },
  };
}

describe("SlackStreamer", () => {
  let client: ReturnType<typeof mockClient>;
  let streamer: SlackStreamer;

  beforeEach(() => {
    client = mockClient();
    streamer = new SlackStreamer(client as any, "C123", "thread-1");
  });

  it("creates initial message on first append", async () => {
    await streamer.append("hello");
    expect(client.chat.postMessage).toHaveBeenCalledTimes(1);
    await streamer.finalize();
  });

  it("finalize calls update on current message", async () => {
    await streamer.append("hello");
    // Wait for scheduled update to fire
    await new Promise((r) => setTimeout(r, 400));
    await streamer.finalize();
    // Should have called update at least once
    expect(client.chat.update).toHaveBeenCalled();
  });

  it("splits message when exceeding 2000 chars", async () => {
    await streamer.append("a".repeat(1900));
    await streamer.append("b".repeat(200));
    await streamer.finalize();

    const posts = client.messages.filter((m) => m.action === "post");
    expect(posts.length).toBeGreaterThanOrEqual(2);
  });

  it("postStatus posts separate message", async () => {
    await streamer.append("working...");
    await streamer.postStatus("🔧 `ls`");
    await streamer.finalize();

    const posts = client.messages.filter((m) => m.action === "post");
    const statusPost = posts.find((p) => p.text?.includes("🔧"));
    expect(statusPost).toBeTruthy();
  });

  it("handles empty finalize gracefully", async () => {
    await streamer.finalize();
    expect(client.chat.postMessage).not.toHaveBeenCalled();
  });
});
