import * as React from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { allTimeZones, zoneLabel } from "@/lib/schoolDay";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";

/** A searchable list of time zones by their IANA name (type a city to filter). */
export function TimeZoneSelect({
  id,
  value,
  onChange,
  className,
}: {
  id?: string;
  value: string | null | undefined;
  onChange: (value: string) => void;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const zones = React.useMemo(() => allTimeZones(value), [value]);
  const pick = (z: string) => {
    onChange(z);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          data-testid="time-zone-select"
          className={cn(
            "flex h-10 sm:h-9 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-base md:text-sm shadow-xs focus-visible:outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/25",
            className,
          )}
        >
          <span className={cn("truncate", !value && "text-muted-foreground")} translate={value ? "no" : undefined}>{value ? zoneLabel(value) : t("common.timeZonePick")}</span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent aria-label={t("common.timeZonePick")} className="w-[var(--radix-popover-trigger-width)] min-w-[min(16rem,calc(100vw-1rem))] p-0" align="start">
        <Command>
          <CommandInput placeholder={t("common.timeZoneSearch")} />
          <CommandList className="max-h-64">
            <CommandEmpty>{t("common.timeZoneNone")}</CommandEmpty>
            {value && (
              <CommandItem value={`__clear ${t("common.countryClear")}`} onSelect={() => pick("")}>
                <X className="mr-2 h-4 w-4" aria-hidden="true" />
                {t("common.countryClear")}
              </CommandItem>
            )}
            {zones.map((z) => (
              <CommandItem key={z} value={`${zoneLabel(z)} ${z}`} onSelect={() => pick(z)} translate="no">
                <Check className={cn("mr-2 h-4 w-4", z === value ? "opacity-100" : "opacity-0")} aria-hidden="true" />
                {zoneLabel(z)}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
