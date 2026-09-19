import { describe, expect, it, vi } from "vitest";
import { createBillingRefresh, watchBillingRefresh } from "../src/app/billing-refresh";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe("customer billing refresh", () => {
  it("deduplicates background reads and refreshes again after submission", async () => {
    const pending = deferred<string[]>();
    const load = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValueOnce(["new-source"]);
    const receive = vi.fn();
    const errors = vi.fn();
    const controller = createBillingRefresh(load, receive, errors);
    const first = controller.refresh();
    expect(controller.refresh()).toBe(first);
    const submitted = controller.afterSubmission();
    await Promise.resolve();
    expect(load).toHaveBeenCalledTimes(1);
    pending.resolve([]);
    await submitted;
    expect(load).toHaveBeenCalledTimes(2);
    expect(receive.mock.calls).toEqual([[[]], [["new-source"]]]);
    expect(errors).toHaveBeenLastCalledWith(null);
  });

  it("keeps the last successful result on failure and clears the error on retry", async () => {
    const load = vi.fn().mockResolvedValueOnce(["issued"]).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(["paid"]);
    const receive = vi.fn();
    const errors = vi.fn();
    const { refresh } = createBillingRefresh(load, receive, errors);
    await refresh();
    await refresh();
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenLastCalledWith(["issued"]);
    expect(errors).toHaveBeenLastCalledWith("Could not refresh your billing");
    await refresh(); // the Retry action uses the same refresh function
    expect(receive).toHaveBeenLastCalledWith(["paid"]);
    expect(errors).toHaveBeenLastCalledWith(null);
  });

  it("initial failure is an error, not an empty billing list", async () => {
    const receive = vi.fn();
    const errors = vi.fn();
    const { refresh } = createBillingRefresh(async () => { throw new Error("offline"); }, receive, errors);
    await refresh();
    expect(receive).not.toHaveBeenCalled();
    expect(errors).toHaveBeenCalledWith("Could not refresh your billing");
  });

  it("refreshes on visible timer/focus/visibility events and removes all subscriptions", () => {
    const refresh = vi.fn().mockResolvedValue(undefined);
    const page = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    let timer!: () => void;
    const browser = Object.assign(new EventTarget(), {
      setInterval: vi.fn((callback: () => void, ms: number) => { expect(ms).toBe(30000); timer = callback; return 1; }),
      clearInterval: vi.fn(),
    });
    const cleanup = watchBillingRefresh(refresh, page, browser as unknown as Parameters<typeof watchBillingRefresh>[2]);
    expect(refresh).toHaveBeenCalledTimes(1);
    timer(); browser.dispatchEvent(new Event("focus")); page.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(4);
    page.visibilityState = "hidden";
    timer(); browser.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(4);
    cleanup();
    expect(browser.clearInterval).toHaveBeenCalledWith(1);
    page.visibilityState = "visible";
    browser.dispatchEvent(new Event("focus")); page.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(4);
  });
});
