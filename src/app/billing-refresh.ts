/** Shared reads preserve the last successful value and expose failures separately. */
export function createBillingRefresh<T>(
  load: () => Promise<T>,
  receive: (value: T) => void,
  reportError: (message: string | null) => void,
) {
  let inFlight: Promise<void> | null = null;
  const refresh = (): Promise<void> => {
    if (inFlight) return inFlight;
    inFlight = Promise.resolve().then(load).then((value) => {
      receive(value);
      reportError(null);
    }).catch(() => {
      reportError("Could not refresh your billing");
    }).finally(() => { inFlight = null; });
    return inFlight;
  };
  return {
    refresh,
    /** A read begun before submission may omit the new source. */
    async afterSubmission(): Promise<void> {
      await inFlight;
      await refresh();
    },
  };
}

/** Injectable event sources make background refresh/cleanup testable without a DOM. */
export function watchBillingRefresh(
  refresh: () => Promise<void>,
  page: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">,
  browser: Pick<Window, "addEventListener" | "removeEventListener" | "setInterval" | "clearInterval">,
): () => void {
  void refresh();
  const visible = () => {
    if (page.visibilityState === "visible") void refresh();
  };
  const timer = browser.setInterval(visible, 30_000);
  browser.addEventListener("focus", visible);
  page.addEventListener("visibilitychange", visible);
  return () => {
    browser.clearInterval(timer);
    browser.removeEventListener("focus", visible);
    page.removeEventListener("visibilitychange", visible);
  };
}
