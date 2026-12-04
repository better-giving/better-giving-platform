import { describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";
import { Radio, RadioGroup } from "./radio";

describe("RadioGroup", () => {
  test("every radio takes the group's name, a radio's own name wins, and the checked one posts", async () => {
    const screen = await render(
      <form data-testid="form">
        <RadioGroup legend="How should we send your receipt?" name="receipt">
          <Radio value="email" defaultChecked>
            Email
          </Radio>
          <Radio value="post">Postal mail</Radio>
          <Radio value="other" name="elsewhere">
            Somewhere else
          </Radio>
        </RadioGroup>
      </form>
    );
    await expect
      .element(
        screen.getByRole("group", { name: "How should we send your receipt?" })
      )
      .toBeInTheDocument();
    await expect
      .element(screen.getByRole("radio", { name: "Email" }))
      .toHaveAttribute("name", "receipt");
    await expect
      .element(screen.getByRole("radio", { name: "Postal mail" }))
      .toHaveAttribute("name", "receipt");
    await expect
      .element(screen.getByRole("radio", { name: "Somewhere else" }))
      .toHaveAttribute("name", "elsewhere");

    const form = screen.getByTestId("form").element() as HTMLFormElement;
    await screen.getByText("Postal mail").click();
    expect(new FormData(form).get("receipt")).toBe("post");
  });

  test("an error marks every radio invalid and describes the group once, after the caller's ids", async () => {
    const screen = await render(
      <>
        <p id="why">We only send one.</p>
        <RadioGroup
          legend="Receipt"
          name="receipt"
          error="required"
          aria-describedby="why"
        >
          <Radio value="email">Email</Radio>
          <Radio value="post">Postal mail</Radio>
        </RadioGroup>
      </>
    );
    const group = screen.getByRole("group", { name: "Receipt" });
    await expect
      .element(group)
      .toHaveAccessibleDescription("We only send one. required");
    expect(
      group.element().getAttribute("aria-describedby")?.split(" ")[0]
    ).toBe("why");
    expect(
      screen.getByText("required", { exact: true }).elements()
    ).toHaveLength(1);
    const radios = screen.getByRole("radio").elements();
    expect(radios).toHaveLength(2);
    for (const r of radios) expect(r.getAttribute("aria-invalid")).toBe("true");

    await screen.rerender(
      <RadioGroup legend="Receipt" name="receipt">
        <Radio value="email">Email</Radio>
        <Radio value="post">Postal mail</Radio>
      </RadioGroup>
    );
    await expect.element(group).not.toHaveAttribute("aria-describedby");
    const plain = screen.getByRole("radio").elements();
    expect(plain).toHaveLength(2);
    for (const r of plain) expect(r.hasAttribute("aria-invalid")).toBe(false);
  });

  test("one tab stop on the checked radio; arrow keys move and check, skipping a disabled radio", async () => {
    const screen = await render(
      <>
        <button type="button">Before</button>
        <RadioGroup legend="Receipt" name="receipt">
          <Radio value="email">Email</Radio>
          <Radio value="post" defaultChecked>
            Postal mail
          </Radio>
          <Radio value="text" disabled>
            Text message
          </Radio>
          <Radio value="none">No receipt</Radio>
        </RadioGroup>
        <button type="button">After</button>
      </>
    );
    const post = screen.getByRole("radio", { name: "Postal mail" });
    const none = screen.getByRole("radio", { name: "No receipt" });
    const email = screen.getByRole("radio", { name: "Email" });

    (
      screen.getByRole("button", { name: "Before" }).element() as HTMLElement
    ).focus();
    await userEvent.tab();
    await expect.element(post).toHaveFocus();
    await userEvent.tab();
    await expect
      .element(screen.getByRole("button", { name: "After" }))
      .toHaveFocus();

    await userEvent.tab({ shift: true });
    await expect.element(post).toHaveFocus();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(none).toHaveFocus();
    await expect.element(none).toBeChecked();
    await expect.element(post).not.toBeChecked();
    await expect
      .element(screen.getByRole("radio", { name: "Text message" }))
      .not.toBeChecked();

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(email).toBeChecked();
  });

  test("a disabled radio is not checked by a press on its words", async () => {
    const screen = await render(
      <RadioGroup legend="Receipt" name="receipt">
        <Radio value="email" defaultChecked>
          Email
        </Radio>
        <Radio value="text" disabled>
          Text message
        </Radio>
      </RadioGroup>
    );
    const text = screen.getByRole("radio", { name: "Text message" });
    await expect.element(text).toBeDisabled();
    await screen.getByText("Text message").click({ force: true });
    await expect.element(text).not.toBeChecked();
    await expect
      .element(screen.getByRole("radio", { name: "Email" }))
      .toBeChecked();
  });
});
