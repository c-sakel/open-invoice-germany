// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CategoryPicker, categoryPickerOptions } from "@/components/accounting/CategoryPicker";
import { categoryHelp } from "@/domain/accounting/category/category-help";
import { SYSTEM_CATEGORIES } from "@/domain/accounting/category/system-categories";

const all = SYSTEM_CATEGORIES.map((c) => ({ key: c.key, name: c.name }));

beforeEach(() => {
  localStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

/** Erster Treffer nach Eingabe des Suchworts. */
function firstHit(word: string): string {
  render(<CategoryPicker value="" onChange={() => {}} categories={all} />);
  const field = screen.getByRole("combobox", { name: "Kategorie" });
  fireEvent.click(field);
  fireEvent.change(field, { target: { value: word } });
  const text = within(screen.getByRole("listbox")).getAllByRole("option")[0]?.textContent ?? "";
  cleanup();
  return all.find((c) => text.startsWith(c.name))?.key ?? text;
}

describe("Kategorie-Auswahl", () => {
  it("jede Systemkategorie hat Gruppe, Erklärung und Suchwörter", () => {
    expect(all.filter((c) => !categoryHelp(c.key)?.help || !categoryHelp(c.key)?.group).map((c) => c.key)).toEqual([]);
  });

  it("Alltagswörter finden die passende Kategorie", () => {
    expect(["Tanken", "Ladestrom", "ladesaeule"].map(firstHit)).toEqual(["KFZ_BETRIEB", "KFZ_BETRIEB", "KFZ_BETRIEB"]);
  });

  it("eigene Kategorien stehen zuerst, gesperrte gespeicherte bleiben sichtbar", () => {
    const options = categoryPickerOptions([...all, { key: "MEINE", name: "Meine Kategorie" }]);
    expect(options[0]).toMatchObject({ id: "MEINE", group: "Eigene Kategorien" });
    render(<CategoryPicker value="WEG" onChange={() => {}} categories={all} />);
    expect((screen.getByRole("combobox") as HTMLInputElement).value).toBe("WEG (nicht mehr verwendbar)");
  });

  it("in einem offenen Dialog liegt die Liste im Dialog, sonst wäre sie nicht bedienbar", () => {
    const { container } = render(
      <dialog open>
        <CategoryPicker value="" onChange={() => {}} categories={all} />
      </dialog>,
    );
    fireEvent.click(screen.getByRole("combobox"));
    expect(container.querySelector("dialog")?.contains(screen.getByRole("listbox"))).toBe(true);
  });
});
