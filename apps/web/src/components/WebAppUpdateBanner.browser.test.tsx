import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../test/render";
import { WebAppUpdateBannerView } from "./WebAppUpdateBanner";

describe("WebAppUpdateBannerView", () => {
  it("shows the reload banner, reloads on click, and reappears when an even newer version arrives", async () => {
    const onReload = vi.fn();
    await using screen = await render(
      <WebAppUpdateBannerView
        update={{
          clientVersion: "0.1.17-nightly.20261213.6158",
          serverVersion: "0.1.18-nightly.20261219.6465",
        }}
        onReload={onReload}
      />,
      { router: false },
    );

    await expect.element(screen.getByRole("alert")).toBeInTheDocument();
    await expect.element(screen.getByText("Update available")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(onReload).toHaveBeenCalledOnce();

    await userEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    await expect.element(screen.getByRole("alert")).not.toBeInTheDocument();

    await screen.rerender(
      <WebAppUpdateBannerView
        update={{
          clientVersion: "0.1.17-nightly.20261213.6158",
          serverVersion: "0.1.18-nightly.20261220.6500",
        }}
        onReload={onReload}
      />,
    );
    await expect.element(screen.getByRole("alert")).toBeInTheDocument();
  });
});
