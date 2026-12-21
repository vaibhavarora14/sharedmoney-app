import { injectSpeedInsights } from "@vercel/speed-insights";
import { afterEach, describe, expect, it, vi } from "vitest";
import { enableSpeedInsights } from "./speedInsights";

vi.mock("@vercel/speed-insights", () => ({ injectSpeedInsights: vi.fn() }));

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("enableSpeedInsights", () => {
  it("skips the Vercel reporter on Cloudflare builds", () => {
    vi.stubGlobal("window", {});
    vi.stubEnv("VITE_WEB_HOST", "cloudflare");

    enableSpeedInsights();

    expect(injectSpeedInsights).not.toHaveBeenCalled();
  });

  it("registers the sanitized reporter for the existing Vercel build", () => {
    vi.stubGlobal("window", {});
    vi.stubEnv("VITE_WEB_HOST", "");

    enableSpeedInsights();

    expect(injectSpeedInsights).toHaveBeenCalledOnce();
    expect(injectSpeedInsights).toHaveBeenCalledWith({
      beforeSend: expect.any(Function),
    });
  });
});
