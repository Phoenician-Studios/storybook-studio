// @vitest-environment jsdom
import { pageCreditLine } from "@storybook-studio/book-layout";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PagePreview } from "./PagePreview";

// SS-86: an AI picture is labelled in the preview, and the page credit says
// "polished with AI helpers" when the page's AI log has a helper. Synthetic data.

afterEach(cleanup);
const label = { text: "AI helper", kidText: "A computer helped with this." };
const mia = { kind: "child", nickname: "Mia", ageBand: "5-8" } as const;

describe("PagePreview", () => {
  it("labels an AI picture and shows the AI part of the credit", () => {
    const credit = pageCreditLine({ writers: [mia], illustrators: [mia], polishedWithAiHelpers: true, wordsDraftedByAi: false, aiMadePictures: false });
    render(<PagePreview trim="hardcover_8_5x8_5" layout="picture_top" text="Synthetic words." picture={{ imageUrl: "/media/v1-token", aiLabel: label }} credit={credit} />);
    expect(screen.getByTestId("ai-helper-label").textContent).toContain("AI helper");
    expect(screen.getByText("Words by Mia · Pictures by Mia, polished with AI helpers")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Picture made with an AI helper" })).toBeTruthy();
  });

  it("shows no AI label on the child's own picture", () => {
    render(
      <PagePreview trim="hardcover_8_5x8_5" layout="picture_top" text="Synthetic words." picture={{ imageUrl: "/media/original-token", aiLabel: null }} credit="Words by Mia · Pictures by Mia" />,
    );
    expect(screen.queryByTestId("ai-helper-label")).toBeNull();
  });
});
