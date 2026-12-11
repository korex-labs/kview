// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import SignalExclusionsDialog, { canAddSignalExclusionRule } from "./SignalExclusionsDialog";

afterEach(cleanup);

describe("SignalExclusionsDialog", () => {
  it("creates a structured exclusion rule", () => {
    const onSave = vi.fn();
    render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="global"
        inheritedRules={[]}
        onClose={() => undefined}
        onSave={onSave}
        onUseInherited={() => undefined}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Add exclusion rule" }));
    const pattern = screen.getByLabelText("RE2 pattern");
    expect((pattern as HTMLInputElement).value).toBe("");
    expect(pattern.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByText("Required")).toBeTruthy();
    expect(screen.getByLabelText("Description").getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(pattern, { target: { value: "^canary-" } });
    expect(pattern.getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(screen.getByLabelText("Description"), { target: { value: "Expected canary" } });
    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));
    const condition = within(screen.getByRole("dialog", { name: "Add condition" }));
    fireEvent.mouseDown(condition.getByRole("combobox", { name: "Source" }));
    fireEvent.click(screen.getByRole("option", { name: "Label" }));
    expect(condition.getAllByText("Required")).toHaveLength(2);
    const key = condition.getByLabelText("Metadata key");
    fireEvent.change(key, { target: { value: "tier" } });
    expect(key.getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(key, { target: { value: "" } });
    expect(key.getAttribute("aria-invalid")).toBe("true");
    const regex = condition.getByLabelText("RE2 pattern");
    fireEvent.change(regex, { target: { value: "api" } });
    expect(regex.getAttribute("aria-invalid")).toBe("false");
    fireEvent.change(regex, { target: { value: "" } });
    expect(condition.getAllByText("Required")).toHaveLength(2);
    fireEvent.change(regex, { target: { value: "[" } });
    expect(condition.getByText(/Invalid regular expression/i)).toBeTruthy();
    fireEvent.mouseDown(condition.getByRole("combobox", { name: "Operator" }));
    fireEvent.click(screen.getByRole("option", { name: "Exists" }));
    expect(regex.getAttribute("aria-invalid")).toBe("false");
    expect((regex as HTMLInputElement).disabled).toBe(true);
    expect(condition.getByText("Required")).toBeTruthy();
    expect((condition.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(key, { key: "Escape" });
    const rule = within(screen.getByRole("dialog", { name: "Add exclusion rule" }));
    expect(rule.getAllByLabelText("RE2 pattern")).toHaveLength(1);
    fireEvent.click(rule.getByRole("button", { name: "Add condition" }));
    const next = within(screen.getByRole("dialog", { name: "Add condition" }));
    fireEvent.change(next.getByLabelText("RE2 pattern"), { target: { value: "-test$" } });
    fireEvent.click(next.getByRole("button", { name: "Add" }));
    fireEvent.click(rule.getByRole("button", { name: "Add" }));
    expect(onSave).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save exclusions" }));

    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onSave.mock.calls[0][0].rules).toHaveLength(1);
    expect(onSave.mock.calls[0][0].rules[0]).toMatchObject({
      enabled: true,
      description: "Expected canary",
      match: "all",
      conditions: [{ source: "name", operator: "regex", pattern: "^canary-" }, { source: "name", operator: "regex", pattern: "-test$" }],
    });
  });

  it("supports explicit empty context replacement and returning to global rules", () => {
    const onSave = vi.fn();
    const onUseInherited = vi.fn();
    const { rerender } = render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="context"
        contextName="prod"
        inheritedRules={[{ id: "global", conditions: [{ source: "name", pattern: "^global-" }] }]}
        exclusions={{ rules: [] }}
        onClose={() => undefined}
        onSave={onSave}
        onUseInherited={onUseInherited}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save exclusions" }));
    expect(onSave).toHaveBeenCalledWith({ rules: [] });

    rerender(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="context"
        contextName="prod"
        inheritedRules={[{ id: "global", conditions: [{ source: "name", pattern: "^global-" }] }]}
        exclusions={{ rules: [] }}
        onClose={() => undefined}
        onSave={onSave}
        onUseInherited={onUseInherited}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Use global rules" }));
    expect(onUseInherited).toHaveBeenCalledTimes(1);
  });

  it("previews draft rules against cached candidates", async () => {
    const onPreview = vi.fn().mockResolvedValue({
      candidateCount: 2,
      matchedCount: 1,
      items: [{ resourceKind: "Pod", namespace: "apps", resourceName: "api-0" }],
    });
    render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="global"
        inheritedRules={[]}
        exclusions={{ rules: [{ id: "api", conditions: [{ source: "name", pattern: "^api-0$" }] }] }}
        onClose={() => undefined}
        onSave={() => undefined}
        onUseInherited={() => undefined}
        onPreview={onPreview}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview matches" }));
    expect(await screen.findByText(/Matches 1 of 2 cached candidates/i)).toBeTruthy();
    expect(screen.getByText(/Pod apps\/api-0/)).toBeTruthy();
    expect(onPreview).toHaveBeenCalledTimes(1);
  });

  it("validates with the backend before saving when preview is available", async () => {
    const onSave = vi.fn();
    const onPreview = vi.fn().mockRejectedValue(new Error("invalid RE2 pattern"));
    render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="global"
        inheritedRules={[]}
        exclusions={{ rules: [{ id: "server-check", conditions: [{ source: "name", pattern: "^api$" }] }] }}
        onClose={() => undefined}
        onSave={onSave}
        onUseInherited={() => undefined}
        onPreview={onPreview}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Save exclusions" }));
    expect(await screen.findByText("invalid RE2 pattern")).toBeTruthy();
    expect(onSave).not.toHaveBeenCalled();
  });

  it("rejects common JavaScript-only regex constructs", () => {
    render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="global"
        inheritedRules={[]}
        exclusions={{ rules: [{ id: "lookahead", conditions: [{ source: "name", pattern: "api(?=-0)" }] }] }}
        onClose={() => undefined}
        onSave={() => undefined}
        onUseInherited={() => undefined}
      />,
    );
    expect(screen.getByRole("button", { name: "Save exclusions" }).getAttribute("disabled")).not.toBeNull();
    expect(screen.getAllByText(/not supported by RE2/i).length).toBeGreaterThan(0);
  });

  it("enforces the backend rule limit for add and duplicate controls", () => {
    expect(canAddSignalExclusionRule(49)).toBe(true);
    expect(canAddSignalExclusionRule(50)).toBe(false);
  });

  it("blocks saving an invalid regular expression", () => {
    render(
      <SignalExclusionsDialog
        open
        signalLabel="Pod restarts"
        scope="global"
        inheritedRules={[]}
        exclusions={{ rules: [{ id: "bad", conditions: [{ source: "name", pattern: "[" }] }] }}
        onClose={() => undefined}
        onSave={() => undefined}
        onUseInherited={() => undefined}
      />,
    );

    expect(screen.getByRole("button", { name: "Save exclusions" }).getAttribute("disabled")).not.toBeNull();
    expect(screen.getAllByText(/Invalid regular expression/i).length).toBeGreaterThan(0);
  });
});
