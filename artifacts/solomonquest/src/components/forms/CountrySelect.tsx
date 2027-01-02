import * as React from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { countryOptions, matchCountry } from "@/lib/countries";
import { getLocale, t } from "@/i18n";
import { cn } from "@/lib/utils";

/**
 * A searchable list of countries (type to filter), shown in the reader's
 * language, storing the English name (lib/countries.ts). A value saved
 * before the list existed that isn't a known country is still shown, so it
 * isn't lost until someone picks another.
 */
export function CountrySelect({
  id,
  value,
  onChange,
  className,
  placeholder,
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  className?: string;
  placeholder?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const locale = getLocale();
  const options = React.useMemo(() => countryOptions(locale), [locale]);
  const stored = matchCountry(value, locale) ?? (value?.trim() || "");
  const label = options.find((o) => o.value === stored)?.label ?? stored;

  // Normalise an old free-text value ("kenya ") to the list's spelling.
  React.useEffect(() => {
    if (value && stored && stored !== value) onChange(stored);
  }, [value, stored]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          data-testid="country-select"
          className={cn(
            "flex h-10 sm:h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-base md:text-sm shadow-xs focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
            className,
          )}
        >
          <span className={cn("truncate", !label && "text-muted-foreground")}>{label || placeholder || t("common.countryPick")}</span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={placeholder || t("common.countryPick")} className="w-[var(--radix-popover-trigger-width)] min-w-[min(16rem,calc(100vw-1rem))] p-0" align="start">
        <Command>
          <CommandInput placeholder={t("common.countrySearch")} />
          <CommandList className="max-h-64">
            <CommandEmpty>{t("common.countryNone")}</CommandEmpty>
            {value && (
              <CommandItem
                value={`__clear ${t("common.countryClear")}`}
                onSelect={() => {
                  onChange("");
                  setOpen(false);
                }}
              >
                <X className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("common.countryClear")}
              </CommandItem>
            )}
            {stored && !options.some((o) => o.value === stored) && (
              <CommandItem value={stored} onSelect={() => setOpen(false)}>
                <Check className="mr-2 h-4 w-4" aria-hidden="true" />
                {stored}
              </CommandItem>
            )}
            {options.map((o) => (
              <CommandItem
                key={o.value}
                value={`${o.label} ${o.value}`}
                onSelect={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <Check className={cn("mr-2 h-4 w-4", o.value === stored ? "opacity-100" : "opacity-0")} aria-hidden="true" />
                {o.label}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
