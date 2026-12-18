import { beforeEach, describe, expect, it, vi } from "vitest";

const showInformationMessage = vi.fn();
const showWarningMessage = vi.fn();
const showErrorMessage = vi.fn();

vi.mock("vscode", () => ({
  window: {
    showInformationMessage: (...args: unknown[]) => showInformationMessage(...args),
    showWarningMessage: (...args: unknown[]) => showWarningMessage(...args),
    showErrorMessage: (...args: unknown[]) => showErrorMessage(...args),
  },
}));

describe("notify helper", () => {
  beforeEach(() => {
    showInformationMessage.mockClear();
    showWarningMessage.mockClear();
    showErrorMessage.mockClear();
  });

  it("routes info/warn/error to matching show*Message once each", async () => {
    const { notify } = await import("../../src/notifications/notify");
    notify.info("i");
    notify.warn("w");
    notify.error("e");
    expect(showInformationMessage).toHaveBeenCalledTimes(1);
    expect(showInformationMessage).toHaveBeenCalledWith("i");
    expect(showWarningMessage).toHaveBeenCalledTimes(1);
    expect(showWarningMessage).toHaveBeenCalledWith("w");
    expect(showErrorMessage).toHaveBeenCalledTimes(1);
    expect(showErrorMessage).toHaveBeenCalledWith("e");
  });
});
