import { useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { useAppTranslation } from "@/shared/useAppTranslation";

export type AppWorkspaceMode = "baas" | "raid";

interface WorkspaceSwitcherProps {
  activeWorkspace?: AppWorkspaceMode;
  onSelectWorkspace?: (workspace: AppWorkspaceMode) => void;
}

export default function WorkspaceSwitcher({
  activeWorkspace = "baas",
  onSelectWorkspace,
}: WorkspaceSwitcherProps) {
  const { t } = useAppTranslation();
  const [open, setOpen] = useState(false);
  const baasRef = useRef<HTMLButtonElement>(null);
  const raidRef = useRef<HTMLButtonElement>(null);

  const label = activeWorkspace === "raid" ? "BAAS Raid" : "BAAS";

  const focusWorkspaceItem = (workspace: AppWorkspaceMode) => {
    const target = workspace === "raid" ? raidRef.current : baasRef.current;
    target?.focus();
  };

  const handleSelect = (workspace: AppWorkspaceMode) => {
    setOpen(false);
    if (workspace !== activeWorkspace) {
      onSelectWorkspace?.(workspace);
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-haspopup="menu"
          data-workspace={activeWorkspace}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
            }
          }}
          className="-ml-2 inline-flex min-w-0 items-center gap-1.5 rounded-[10px] bg-transparent px-2 py-0.5 text-[16px] font-semibold leading-7 tracking-[-0.01em] text-foreground outline-none hover:bg-sidebar-accent"
        >
          <span className="truncate">{label}</span>
          <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.6} />
        </button>
      </PopoverTrigger>
      <PopoverContent
        role="menu"
        aria-label={label}
        align="start"
        sideOffset={5}
        className="w-64 rounded-[14px] bg-popover p-1.5 backdrop-blur-none backdrop-saturate-100"
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusWorkspaceItem(activeWorkspace);
        }}
        onKeyDown={(event) => {
          if (event.key === "Home") {
            event.preventDefault();
            focusWorkspaceItem("baas");
          } else if (event.key === "End") {
            event.preventDefault();
            focusWorkspaceItem("raid");
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const isRaidFocused = document.activeElement === raidRef.current;
            focusWorkspaceItem(isRaidFocused ? "baas" : "raid");
          }
        }}
      >
        <button
          ref={baasRef}
          type="button"
          role="menuitemradio"
          aria-checked={activeWorkspace === "baas"}
          onClick={() => handleSelect("baas")}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">BAAS</span>
            <span className="mt-0.5 block text-xs leading-[18px] text-muted-foreground">
              {t("app.modeBaasDescription")}
            </span>
          </span>
          {activeWorkspace === "baas" ? (
            <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
        </button>
        <button
          ref={raidRef}
          type="button"
          role="menuitemradio"
          aria-checked={activeWorkspace === "raid"}
          onClick={() => handleSelect("raid")}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">BAAS Raid</span>
            <span className="mt-0.5 block text-xs leading-[18px] text-muted-foreground">
              {t("app.modeRaidDescription")}
            </span>
          </span>
          {activeWorkspace === "raid" ? (
            <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
        </button>
      </PopoverContent>
    </Popover>
  );
}
