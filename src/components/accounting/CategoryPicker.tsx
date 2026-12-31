"use client";

import { useMemo } from "react";
import { SearchSelect, type SearchSelectOption } from "@/components/ui/SearchSelect";
import { CATEGORY_GROUPS, categoryHelp } from "@/domain/accounting/category/category-help";

const OWN_GROUP = "Eigene Kategorien";

/** Auswahlliste mit Gruppen, Erklaerung und Suchwoertern; eigene Kategorien stehen zuerst. */
export function categoryPickerOptions(categories: readonly { key: string; name: string }[], hints?: Readonly<Record<string, string>>): SearchSelectOption[] {
  const rank = (group: string) => (group === OWN_GROUP ? -1 : CATEGORY_GROUPS.findIndex((g) => g === group));
  return categories
    .map((c) => {
      const help = categoryHelp(c.key);
      const subtitle = [help?.help, hints?.[c.key]].filter(Boolean).join(" · ");
      return { id: c.key, label: c.name, group: help?.group ?? OWN_GROUP, ...(subtitle ? { subtitle } : {}), ...(help ? { keywords: help.keywords } : {}) };
    })
    .sort((a, b) => rank(a.group) - rank(b.group));
}

interface Props {
  value: string;
  onChange: (key: string) => void;
  categories: readonly { key: string; name: string }[];
  /** Zusatz je Kategorie hinter der Erklaerung, z. B. „Beleg erforderlich“. */
  hints?: Readonly<Record<string, string>>;
  label?: string;
  disabled?: boolean;
  required?: boolean;
  name?: string;
}

/** Kategorie suchen statt blaettern: Alltagswoerter wie „Tanken“ finden die passende Kategorie, zuletzt verwendete stehen oben. */
export function CategoryPicker({ value, onChange, categories, hints, label = "Kategorie", disabled, required, name }: Props) {
  const options = useMemo(() => {
    const list = categoryPickerOptions(categories, hints);
    // Gespeicherte, inzwischen gesperrte Kategorie bleibt sichtbar, statt still zu verschwinden.
    if (value !== "" && !list.some((o) => o.id === value)) list.unshift({ id: value, label: `${value} (nicht mehr verwendbar)`, group: OWN_GROUP });
    return list;
  }, [categories, hints, value]);
  return (
    <SearchSelect
      label={label}
      value={value === "" ? null : value}
      onChange={(id) => onChange(id ?? "")}
      options={options}
      placeholder="Suchen, z. B. Tanken, Hotel, Software"
      recentKey="accounting-category"
      disabled={disabled}
      required={required}
      name={name}
    />
  );
}
