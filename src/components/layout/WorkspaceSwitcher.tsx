import { useRef, useState } from "react";
import { Check, ChevronDown } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/Popover";
import { useAppTranslation } from "@/shared/useAppTranslation";
import {
  useAutoFightWorkbenchStore,
  type RaidWorkbenchSubMode,
} from "@/store/useAutoFightWorkbenchStore";

export type AppWorkspaceMode = "baas" | "raid";

interface WorkspaceSwitcherProps {
  activeWorkspace?: AppWorkspaceMode;
  onSelectWorkspace?: (workspace: AppWorkspaceMode) => void;
}

type SwitcherChoice = "baas" | "raid-workflow" | "raid-annotation";

export default function WorkspaceSwitcher({
  activeWorkspace = "baas",
  onSelectWorkspace,
}: WorkspaceSwitcherProps) {
  const { t } = useAppTranslation();
  const raidSubMode = useAutoFightWorkbenchStore((s) => s.raidSubMode);
  const setRaidSubMode = useAutoFightWorkbenchStore((s) => s.setRaidSubMode);
  const [open, setOpen] = useState(false);
  const baasRef = useRef<HTMLButtonElement>(null);
  const raidRef = useRef<HTMLButtonElement>(null);
  const datasetRef = useRef<HTMLButtonElement>(null);

  const activeChoice: SwitcherChoice =
    activeWorkspace === "baas"
      ? "baas"
      : raidSubMode === "annotation"
        ? "raid-annotation"
        : "raid-workflow";

  const label =
    activeChoice === "baas"
      ? "BAAS"
      : activeChoice === "raid-annotation"
        ? t("autofight.annotation.workspaceTitle")
        : "BAAS Raid";

  const orderedChoices: readonly SwitcherChoice[] = [
    "baas",
    "raid-workflow",
    "raid-annotation",
  ];

  const refForChoice = (choice: SwitcherChoice) => {
    if (choice === "baas") return baasRef.current;
    if (choice === "raid-annotation") return datasetRef.current;
    return raidRef.current;
  };

  const focusWorkspaceItem = (choice: SwitcherChoice) => {
    refForChoice(choice)?.focus();
  };

  const handleSelectBaas = () => {
    setOpen(false);
    if (activeWorkspace !== "baas") {
      onSelectWorkspace?.("baas");
    }
  };

  const handleSelectRaidMode = (subMode: RaidWorkbenchSubMode) => {
    setOpen(false);
    if (raidSubMode !== subMode) {
      setRaidSubMode(subMode);
    }
    if (activeWorkspace !== "raid") {
      onSelectWorkspace?.("raid");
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
          data-raid-submode={activeWorkspace === "raid" ? raidSubMode : undefined}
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
          focusWorkspaceItem(activeChoice);
        }}
        onKeyDown={(event) => {
          if (event.key === "Home") {
            event.preventDefault();
            focusWorkspaceItem("baas");
          } else if (event.key === "End") {
            event.preventDefault();
            focusWorkspaceItem("raid-annotation");
          } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const currentIdx = orderedChoices.findIndex(
              (choice) => refForChoice(choice) === document.activeElement
            );
            const baseIdx = currentIdx >= 0 ? currentIdx : orderedChoices.indexOf(activeChoice);
            const delta = event.key === "ArrowDown" ? 1 : -1;
            const nextIdx = (baseIdx + delta + orderedChoices.length) % orderedChoices.length;
            focusWorkspaceItem(orderedChoices[nextIdx]);
          }
        }}
      >
        <button
          ref={baasRef}
          type="button"
          role="menuitemradio"
          aria-checked={activeChoice === "baas"}
          onClick={handleSelectBaas}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">BAAS</span>
            <span className="mt-0.5 block text-xs leading-[18px] text-muted-foreground">
              {t("app.modeBaasDescription")}
            </span>
          </span>
          {activeChoice === "baas" ? (
            <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
        </button>
        <button
          ref={raidRef}
          type="button"
          role="menuitemradio"
          aria-checked={activeChoice === "raid-workflow"}
          onClick={() => handleSelectRaidMode("workflow")}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">BAAS Raid</span>
            <span className="mt-0.5 block text-xs leading-[18px] text-muted-foreground">
              {t("app.modeRaidDescription")}
            </span>
          </span>
          {activeChoice === "raid-workflow" ? (
            <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
        </button>
        <button
          ref={datasetRef}
          type="button"
          role="menuitemradio"
          aria-checked={activeChoice === "raid-annotation"}
          onClick={() => handleSelectRaidMode("annotation")}
          className="flex w-full items-center gap-3 rounded-[10px] px-3 py-2.5 text-left outline-none hover:bg-secondary focus-visible:bg-secondary"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-[13px] font-semibold">
              {t("autofight.annotation.workspaceTitle")}
            </span>
            <span className="mt-0.5 block text-xs leading-[18px] text-muted-foreground">
              {t("autofight.annotation.workspaceSubtitle")}
            </span>
          </span>
          {activeChoice === "raid-annotation" ? (
            <Check className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.8} />
          ) : null}
        </button>
      </PopoverContent>
    </Popover>
  );
}
