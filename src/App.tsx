import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";

import "./App.css";
import {
  TerminalPane,
  type TerminalPaneHandle,
} from "./components/TerminalPane";

import { LearnPanel } from "./components/LearnPanel";
import { AtlasPanel } from "./components/AtlasPanel";

type QuickCommand = {
  id: string;
  label: string;
  command: string;
  category: string;
};

type RecentCommand = {
  id: string;
  command: string;
  usedAt: number;
};

type TerminalTab = {
  id: string;
  title: string;
};

type PaletteItem = {
  id: string;
  command: string;
  label: string;
  meta: string;
  kind: "quick-op" | "recent";
};

type QuickOpDraft = {
  label: string;
  command: string;
  category: string;
};

const QUICK_OPS_STORAGE_KEY = "nexus.custom-quick-ops";
const QUICK_OPS_ORDER_STORAGE_KEY = "nexus.quick-op-order";
const HIDDEN_QUICK_OPS_STORAGE_KEY = "nexus.hidden-quick-ops";
const RECENT_COMMANDS_STORAGE_KEY = "nexus.recent-commands";

const defaultQuickCommands: QuickCommand[] = [
  {
    id: "update-fedora",
    label: "Update Fedora",
    command: "sudo dnf upgrade --refresh",
    category: "SYSTEM",
  },
  {
    id: "update-flatpaks",
    label: "Update Flatpaks",
    command: "flatpak update",
    category: "SYSTEM",
  },
  {
    id: "clean-packages",
    label: "Clean Packages",
    command: "sudo dnf autoremove",
    category: "SYSTEM",
  },
  {
    id: "failed-services",
    label: "Failed Services",
    command: "systemctl --failed",
    category: "DIAGNOSTICS",
  },
  {
    id: "boot-errors",
    label: "Boot Errors",
    command: "journalctl -p 3 -xb",
    category: "DIAGNOSTICS",
  },
  {
    id: "system-monitor",
    label: "System Monitor",
    command: "btop",
    category: "TOOLS",
  },
];

const builtInQuickCommandIds = new Set(
  defaultQuickCommands.map((item) => item.id),
);

function createEmptyQuickOpDraft(): QuickOpDraft {
  return {
    label: "",
    command: "",
    category: "CUSTOM",
  };
}

function uniqueQuickOpIds(values: unknown): string[] {
  if (!Array.isArray(values)) {
    return [];
  }

  const seen = new Set<string>();

  return values.filter((value): value is string => {
    if (typeof value !== "string" || !value || seen.has(value)) {
      return false;
    }

    seen.add(value);
    return true;
  });
}

function buildQuickOpOrder(
  storedOrder: string[],
  commands: QuickCommand[],
): string[] {
  const knownIds = commands.map((item) => item.id);
  const knownIdSet = new Set(knownIds);

  return [
    ...storedOrder.filter((id) => knownIdSet.has(id)),
    ...knownIds.filter((id) => !storedOrder.includes(id)),
  ];
}

function isBuiltInQuickCommand(item: QuickCommand): boolean {
  return builtInQuickCommandIds.has(item.id);
}

function loadStoredValue<T>(key: string, fallback: T): T {
  try {
    const rawValue = localStorage.getItem(key);

    if (!rawValue) {
      return fallback;
    }

    return JSON.parse(rawValue) as T;
  } catch {
    return fallback;
  }
}

function App() {
  const terminalRefs = useRef<
    Record<string, TerminalPaneHandle | null>
  >({});

  const paletteInputRef = useRef<HTMLInputElement | null>(null);

  const [tabs, setTabs] = useState<TerminalTab[]>([
    {
      id: "main-terminal",
      title: "FEDORA",
    },
  ]);

  const [activeTabId, setActiveTabId] = useState("main-terminal");

  const [customQuickCommands, setCustomQuickCommands] = useState<
    QuickCommand[]
  >(() =>
    loadStoredValue<QuickCommand[]>(
      QUICK_OPS_STORAGE_KEY,
      [],
    ),
  );

  const [recentCommands, setRecentCommands] = useState<
    RecentCommand[]
  >(() =>
    loadStoredValue<RecentCommand[]>(
      RECENT_COMMANDS_STORAGE_KEY,
      [],
    ),
  );

  const [isPaletteOpen, setIsPaletteOpen] = useState(false);
  const [paletteQuery, setPaletteQuery] = useState("");
  const [selectedPaletteIndex, setSelectedPaletteIndex] =
    useState(0);

  const [quickOpOrder, setQuickOpOrder] = useState<string[]>(
    () =>
      uniqueQuickOpIds(
        loadStoredValue<unknown>(
          QUICK_OPS_ORDER_STORAGE_KEY,
          [],
        ),
      ),
  );

  const [hiddenQuickOpIds, setHiddenQuickOpIds] = useState<
    string[]
  >(() =>
    uniqueQuickOpIds(
      loadStoredValue<unknown>(
        HIDDEN_QUICK_OPS_STORAGE_KEY,
        [],
      ),
    ),
  );

  const [isQuickOpsManagerOpen, setIsQuickOpsManagerOpen] =
    useState(false);

  const [isQuickOpEditorOpen, setIsQuickOpEditorOpen] =
    useState(false);

  const [quickOpEditingId, setQuickOpEditingId] = useState<
    string | null
  >(null);

  const [quickOpDraft, setQuickOpDraft] = useState<QuickOpDraft>(
    createEmptyQuickOpDraft,
  );

  const [quickOpPendingDelete, setQuickOpPendingDelete] =
    useState<QuickCommand | null>(null);

  const [isLearnOpen, setIsLearnOpen] = useState(false);
  const [isAtlasOpen, setIsAtlasOpen] = useState(false);

  const allQuickCommands = useMemo(
    () => [...defaultQuickCommands, ...customQuickCommands],
    [customQuickCommands],
  );

  const orderedQuickCommands = useMemo(() => {
    const orderedIds = buildQuickOpOrder(
      quickOpOrder,
      allQuickCommands,
    );

    const quickOpsById = new Map(
      allQuickCommands.map((item) => [item.id, item]),
    );

    return orderedIds
      .map((id) => quickOpsById.get(id))
      .filter(
        (item): item is QuickCommand => item !== undefined,
      );
  }, [allQuickCommands, quickOpOrder]);

  const visibleQuickCommands = useMemo(
    () =>
      orderedQuickCommands.filter(
        (item) => !hiddenQuickOpIds.includes(item.id),
      ),
    [hiddenQuickOpIds, orderedQuickCommands],
  );

  const hiddenQuickCommands = useMemo(
    () =>
      orderedQuickCommands.filter((item) =>
        hiddenQuickOpIds.includes(item.id),
      ),
    [hiddenQuickOpIds, orderedQuickCommands],
  );

  useEffect(() => {
    localStorage.setItem(
      QUICK_OPS_STORAGE_KEY,
      JSON.stringify(customQuickCommands),
    );
  }, [customQuickCommands]);

  useEffect(() => {
    localStorage.setItem(
      QUICK_OPS_ORDER_STORAGE_KEY,
      JSON.stringify(quickOpOrder),
    );
  }, [quickOpOrder]);

  useEffect(() => {
    localStorage.setItem(
      HIDDEN_QUICK_OPS_STORAGE_KEY,
      JSON.stringify(hiddenQuickOpIds),
    );
  }, [hiddenQuickOpIds]);

  useEffect(() => {
    localStorage.setItem(
      RECENT_COMMANDS_STORAGE_KEY,
      JSON.stringify(recentCommands),
    );
  }, [recentCommands]);

  useEffect(() => {
    const frameId = window.requestAnimationFrame(() => {
      terminalRefs.current[activeTabId]?.fit();
      terminalRefs.current[activeTabId]?.focus();
    });

    return () => {
      window.cancelAnimationFrame(frameId);
    };
  }, [activeTabId]);

  const recordRecentCommand = useCallback((rawCommand: string) => {
    const command = rawCommand.trim();

    if (!command) {
      return;
    }

    setRecentCommands((previousCommands) => {
      const withoutDuplicates = previousCommands.filter(
        (item) => item.command !== command,
      );

      return [
        {
          id: crypto.randomUUID(),
          command,
          usedAt: Date.now(),
        },
        ...withoutDuplicates,
      ].slice(0, 12);
    });
  }, []);

  const runActiveCommand = useCallback(
    (command: string) => {
      terminalRefs.current[activeTabId]?.runCommand(command);
    },
    [activeTabId],
  );

  const focusActiveTerminal = useCallback(() => {
    terminalRefs.current[activeTabId]?.fit();
    terminalRefs.current[activeTabId]?.focus();
  }, [activeTabId]);

  const captureActiveTerminalSelection = useCallback(() => {
    return (
      terminalRefs.current[activeTabId]?.getSelectedText() ?? ""
    );
  }, [activeTabId]);

  const closeAtlas = useCallback(() => {
    setIsAtlasOpen(false);

    window.setTimeout(() => {
      focusActiveTerminal();
    }, 0);
  }, [focusActiveTerminal]);

const saveAtlasQuickOp = useCallback(
  (rawCommand: string) => {
    const command = rawCommand.trim();

    if (!command) {
      return;
    }

    const existingQuickOp = allQuickCommands.find(
      (item) => item.command === command,
    );

    if (existingQuickOp) {
      setHiddenQuickOpIds((currentIds) =>
        currentIds.filter((id) => id !== existingQuickOp.id),
      );
      return;
    }

    const compactCommand = command.replace(/\s+/g, " ");

    const label =
      compactCommand.length > 42
        ? `ATLAS: ${compactCommand.slice(0, 39)}...`
        : `ATLAS: ${compactCommand}`;

    const quickOp: QuickCommand = {
      id: crypto.randomUUID(),
      label,
      command,
      category: "ATLAS",
    };

    setCustomQuickCommands((currentCommands) => [
      quickOp,
      ...currentCommands,
    ]);

    setQuickOpOrder((currentOrder) => [
      quickOp.id,
      ...currentOrder.filter((id) => id !== quickOp.id),
    ]);
  },
  [allQuickCommands],
);

  const activeTabTitle =
    tabs.find((tab) => tab.id === activeTabId)?.title ??
    "ACTIVE SESSION";

  const addTerminalTab = () => {
    const nextTabId = `terminal-${crypto.randomUUID()}`;

    setTabs((currentTabs) => [
      ...currentTabs,
      {
        id: nextTabId,
        title: `SESSION ${currentTabs.length + 1}`,
      },
    ]);

    setActiveTabId(nextTabId);
  };

  const closeTerminalTab = (tabId: string) => {
    if (tabId === "main-terminal") {
      return;
    }

    const tabIndex = tabs.findIndex((tab) => tab.id === tabId);

    const remainingTabs = tabs.filter((tab) => tab.id !== tabId);

    setTabs(remainingTabs);

    if (activeTabId === tabId) {
      const nextTab =
        remainingTabs[Math.max(0, tabIndex - 1)] ??
        remainingTabs[0];

      setActiveTabId(nextTab.id);
    }
  };

  const openCommandPalette = useCallback(() => {
    setPaletteQuery("");
    setSelectedPaletteIndex(0);
    setIsPaletteOpen(true);

    window.setTimeout(() => {
      paletteInputRef.current?.focus();
    }, 0);
  }, []);

  const closeCommandPalette = () => {
    setIsPaletteOpen(false);
    setPaletteQuery("");
    setSelectedPaletteIndex(0);

    window.setTimeout(() => {
      focusActiveTerminal();
    }, 0);
  };

  useEffect(() => {
    const keyboardShortcutHandler = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (quickOpPendingDelete) {
          event.preventDefault();
          setQuickOpPendingDelete(null);
          return;
        }

        if (isQuickOpEditorOpen) {
          event.preventDefault();
          setIsQuickOpEditorOpen(false);
          return;
        }

        if (isQuickOpsManagerOpen) {
          event.preventDefault();
          setIsQuickOpsManagerOpen(false);
          window.setTimeout(() => {
            focusActiveTerminal();
          }, 0);
          return;
        }

        if (isPaletteOpen) {
          event.preventDefault();
          closeCommandPalette();
          return;
        }
      }

      if (
        isQuickOpsManagerOpen ||
        isQuickOpEditorOpen ||
        quickOpPendingDelete
      ) {
        return;
      }

      if (event.key === "F2") {
        event.preventDefault();
        setIsLearnOpen(false);
        setIsAtlasOpen(true);
        return;
      }

      if (event.key === "F1") {
        event.preventDefault();
        setIsAtlasOpen(false);
        setIsLearnOpen(true);
        return;
      }

      if (
        event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "k"
      ) {
        event.preventDefault();
        openCommandPalette();
      }
    };

    window.addEventListener(
      "keydown",
      keyboardShortcutHandler,
      true,
    );

    return () => {
      window.removeEventListener(
        "keydown",
        keyboardShortcutHandler,
        true,
      );
    };
  }, [
    closeCommandPalette,
    focusActiveTerminal,
    isPaletteOpen,
    isQuickOpEditorOpen,
    isQuickOpsManagerOpen,
    openCommandPalette,
    quickOpPendingDelete,
  ]);

  const paletteItems = useMemo<PaletteItem[]>(() => {
    const query = paletteQuery.trim().toLowerCase();

    const matchesQuery = (...values: string[]) => {
      if (!query) {
        return true;
      }

      return values.some((value) =>
        value.toLowerCase().includes(query),
      );
    };

    const quickOpItems = visibleQuickCommands
      .filter((item) =>
        matchesQuery(
          item.label,
          item.command,
          item.category,
        ),
      )
      .map<PaletteItem>((item) => ({
        id: `quick-${item.id}`,
        command: item.command,
        label: item.label,
        meta: `${item.category} · ${item.command}`,
        kind: "quick-op",
      }));

    const recentItems = recentCommands
      .filter((item) => matchesQuery(item.command))
      .map<PaletteItem>((item) => ({
        id: `recent-${item.id}`,
        command: item.command,
        label: item.command,
        meta: "RECENT COMMAND",
        kind: "recent",
      }));

    return [...quickOpItems, ...recentItems].slice(0, 12);
  }, [
    paletteQuery,
    visibleQuickCommands,
    recentCommands,
  ]);

  const executePaletteItem = (item: PaletteItem) => {
    runActiveCommand(item.command);
    closeCommandPalette();
  };

  const toggleFullscreen = async () => {
    try {
      const appWindow = getCurrentWindow();
      const fullscreen = await appWindow.isFullscreen();

      await appWindow.setFullscreen(!fullscreen);
    } catch {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    }
  };

  const openNewQuickOpEditor = () => {
    setQuickOpEditingId(null);
    setQuickOpDraft(createEmptyQuickOpDraft());
    setIsQuickOpEditorOpen(true);
  };

  const openQuickOpEditor = (item: QuickCommand) => {
    if (isBuiltInQuickCommand(item)) {
      return;
    }

    setQuickOpEditingId(item.id);
    setQuickOpDraft({
      label: item.label,
      command: item.command,
      category: item.category,
    });
    setIsQuickOpEditorOpen(true);
  };

  const saveQuickOp = (
    event: React.FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();

    const label = quickOpDraft.label.trim();
    const command = quickOpDraft.command.trim();
    const category =
      quickOpDraft.category.trim().toUpperCase() || "CUSTOM";

    if (!label || !command) {
      return;
    }

    if (quickOpEditingId) {
      setCustomQuickCommands((currentCommands) =>
        currentCommands.map((item) =>
          item.id === quickOpEditingId
            ? {
                ...item,
                label,
                command,
                category,
              }
            : item,
        ),
      );
    } else {
      const quickOp: QuickCommand = {
        id: crypto.randomUUID(),
        label,
        command,
        category,
      };

      setCustomQuickCommands((currentCommands) => [
        quickOp,
        ...currentCommands,
      ]);

      setQuickOpOrder((currentOrder) => [
        quickOp.id,
        ...currentOrder.filter((id) => id !== quickOp.id),
      ]);
    }

    setQuickOpDraft(createEmptyQuickOpDraft());
    setQuickOpEditingId(null);
    setIsQuickOpEditorOpen(false);
  };

  const duplicateQuickOp = (item: QuickCommand) => {
    const duplicate: QuickCommand = {
      id: crypto.randomUUID(),
      label: `Copy of ${item.label}`,
      command: item.command,
      category: item.category,
    };

    setCustomQuickCommands((currentCommands) => [
      duplicate,
      ...currentCommands,
    ]);

    setQuickOpOrder((currentOrder) => [
      duplicate.id,
      ...currentOrder.filter((id) => id !== duplicate.id),
    ]);
  };

  const hideQuickOp = (quickOpId: string) => {
    setHiddenQuickOpIds((currentIds) => {
      if (currentIds.includes(quickOpId)) {
        return currentIds;
      }

      return [...currentIds, quickOpId];
    });
  };

  const restoreQuickOp = (quickOpId: string) => {
    setHiddenQuickOpIds((currentIds) =>
      currentIds.filter((id) => id !== quickOpId),
    );
  };

  const moveQuickOp = (
    quickOpId: string,
    direction: "up" | "down",
  ) => {
    const visibleIds = visibleQuickCommands.map(
      (item) => item.id,
    );

    const currentIndex = visibleIds.indexOf(quickOpId);
    const nextIndex =
      direction === "up" ? currentIndex - 1 : currentIndex + 1;

    if (
      currentIndex < 0 ||
      nextIndex < 0 ||
      nextIndex >= visibleIds.length
    ) {
      return;
    }

    const nextVisibleIds = [...visibleIds];
    const [movedId] = nextVisibleIds.splice(currentIndex, 1);
    nextVisibleIds.splice(nextIndex, 0, movedId);

    const hiddenIdsInOrder = orderedQuickCommands
      .filter((item) => hiddenQuickOpIds.includes(item.id))
      .map((item) => item.id);

    setQuickOpOrder([
      ...nextVisibleIds,
      ...hiddenIdsInOrder,
    ]);
  };

  const requestQuickOpDelete = (item: QuickCommand) => {
    if (isBuiltInQuickCommand(item)) {
      return;
    }

    setQuickOpPendingDelete(item);
  };

  const deleteQuickOp = () => {
    if (!quickOpPendingDelete) {
      return;
    }

    const quickOpId = quickOpPendingDelete.id;

    setCustomQuickCommands((currentCommands) =>
      currentCommands.filter((item) => item.id !== quickOpId),
    );

    setQuickOpOrder((currentOrder) =>
      currentOrder.filter((id) => id !== quickOpId),
    );

    setHiddenQuickOpIds((currentIds) =>
      currentIds.filter((id) => id !== quickOpId),
    );

    setQuickOpPendingDelete(null);
  };

  const restoreBuiltInQuickOps = () => {
    setHiddenQuickOpIds((currentIds) =>
      currentIds.filter(
        (id) => !builtInQuickCommandIds.has(id),
      ),
    );
  };

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">N</span>

          <div>
            <h1>NEXUS</h1>
            <p>LOCAL COMMAND CENTER</p>
          </div>
        </div>

        <div className="system-state">
          <span className="status-dot" />
          <span>LOCAL SESSION</span>
        </div>
      </header>

      <section className="workspace">
        <aside className="sidebar">
          <div className="sidebar-header">
            <span>QUICK OPS</span>

            <div className="sidebar-header-actions">
              <button
                className="icon-button"
                onClick={openNewQuickOpEditor}
                title="Create a Quick Op"
                type="button"
              >
                +
              </button>

              <button
                className="icon-button quick-ops-manage-button"
                onClick={() => setIsQuickOpsManagerOpen(true)}
                title="Manage Quick Ops"
                type="button"
              >
                ⚙
              </button>
            </div>
          </div>

          <div className="command-list">
            {visibleQuickCommands.map((item) => (
              <button
                className="quick-command"
                key={item.id}
                onClick={() => runActiveCommand(item.command)}
                title={`Run: ${item.command}`}
                type="button"
              >
                <span className="command-category">
                  {item.category}
                </span>

                <span className="command-label">
                  {item.label}
                </span>

                <code>{item.command}</code>
              </button>
            ))}
          </div>

          <div className="sidebar-divider" />

          <div className="sidebar-header">
            <span>RECENT</span>
          </div>

          <div className="recent-list">
            {recentCommands.length === 0 ? (
              <span className="recent-empty">
                Run a command to build history.
              </span>
            ) : (
              recentCommands.slice(0, 7).map((item) => (
                <button
                  key={item.id}
                  onClick={() => runActiveCommand(item.command)}
                  title={`Run again: ${item.command}`}
                  type="button"
                >
                  <span>{item.command}</span>
                </button>
              ))
            )}
          </div>

          <div className="sidebar-divider" />

          <div className="sidebar-info">
            <span>PTY ENGINE</span>
            <strong>ONLINE</strong>
            <p>
              Commands execute in your active Fish session.
            </p>
          </div>
        </aside>

        <section className="terminal-section">
          <div className="terminal-tabs">
            {tabs.map((tab) => {
              const isActive = tab.id === activeTabId;

              return (
                <div
                  aria-selected={isActive}
                  className={`terminal-tab ${
                    isActive ? "active" : ""
                  }`}
                  key={tab.id}
                  onClick={() => setActiveTabId(tab.id)}
                  onKeyDown={(event) => {
                    if (
                      event.key === "Enter" ||
                      event.key === " "
                    ) {
                      event.preventDefault();
                      setActiveTabId(tab.id);
                    }
                  }}
                  role="tab"
                  tabIndex={0}
                >
                  <span className="terminal-tab-dot" />

                  <span className="terminal-tab-label">
                    {tab.title}
                  </span>

                  {tab.id !== "main-terminal" && (
                    <button
                      className="tab-close-button"
                      onClick={(event) => {
                        event.stopPropagation();
                        closeTerminalTab(tab.id);
                      }}
                      title={`Close ${tab.title}`}
                      type="button"
                    >
                      ×
                    </button>
                  )}
                </div>
              );
            })}

            <button
              className="terminal-tab terminal-tab-add"
              onClick={addTerminalTab}
              title="Open a new terminal tab"
              type="button"
            >
              +
            </button>

            <div className="terminal-actions">
              <button
                className="atlas-open-button"
                onClick={() => {
                  setIsLearnOpen(false);
                  setIsAtlasOpen(true);
                }}
                title="Open ATLAS · F2"
                type="button"
              >
                ◉ ATLAS
              </button>

              <button
                onClick={openCommandPalette}
                title="Search commands · Ctrl + K"
                type="button"
              >
                ⌕
              </button>

              <button
                onClick={toggleFullscreen}
                title="Toggle fullscreen"
                type="button"
              >
                ⛶
              </button>
            </div>
          </div>

          <div className="terminal-output live-terminal-output">
            {tabs.map((tab) => (
              <div
                className={`terminal-pane-slot ${
                  tab.id === activeTabId ? "active" : ""
                }`}
                key={tab.id}
              >
                <TerminalPane
                  onCommandSubmitted={recordRecentCommand}
                  ref={(instance) => {
                    terminalRefs.current[tab.id] = instance;
                  }}
                  sessionId={tab.id}
                />
              </div>
            ))}
          </div>

          <div className="command-entry terminal-statusbar">
            <span>
              <span className="status-prompt">●</span> LIVE PTY SESSION
            </span>

            <span className="status-help">
              Ctrl + K Search · Click a Quick Op to execute
            </span>
          </div>
        </section>
      </section>

      <footer className="footerbar">
        <span>
          <kbd>Ctrl</kbd> + <kbd>K</kbd> COMMAND CENTER
        </span>

        <span>
          <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>C</kbd> COPY
        </span>

        <span>
          <kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>A</kbd> SELECT ALL
        </span>

        <span>
          <kbd>Ctrl</kbd> + <kbd>R</kbd> FISH HISTORY
        </span>

        <span>
          <kbd>F1</kbd> LEARN
        </span>

        <span className="footer-right">
          NEXUS v0.3.0 // LOCAL
        </span>
      </footer>

      {isPaletteOpen && (
        <div
          className="overlay-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              closeCommandPalette();
            }
          }}
        >
          <section
            aria-label="Command search"
            className="command-palette"
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();

                setSelectedPaletteIndex((currentIndex) =>
                  Math.min(
                    currentIndex + 1,
                    paletteItems.length - 1,
                  ),
                );
              }

              if (event.key === "ArrowUp") {
                event.preventDefault();

                setSelectedPaletteIndex((currentIndex) =>
                  Math.max(currentIndex - 1, 0),
                );
              }

              if (event.key === "Escape") {
                event.preventDefault();
                closeCommandPalette();
              }
            }}
          >
            <form
              onSubmit={(event) => {
                event.preventDefault();

                const selectedItem =
                  paletteItems[selectedPaletteIndex];

                if (selectedItem) {
                  executePaletteItem(selectedItem);
                }
              }}
            >
              <div className="palette-search-row">
                <span>⌕</span>

                <input
                  autoComplete="off"
                  autoFocus
                  onChange={(event) => {
                    setPaletteQuery(event.target.value);
                    setSelectedPaletteIndex(0);
                  }}
                  placeholder="Search commands, favorites, or recent history..."
                  ref={paletteInputRef}
                  value={paletteQuery}
                />

                <kbd>ESC</kbd>
              </div>
            </form>

            <div className="palette-results">
              {paletteItems.length === 0 ? (
                <p className="palette-empty">
                  No matching commands found.
                </p>
              ) : (
                paletteItems.map((item, index) => (
                  <button
                    className={`palette-item ${
                      index === selectedPaletteIndex
                        ? "selected"
                        : ""
                    }`}
                    key={item.id}
                    onClick={() => executePaletteItem(item)}
                    onMouseEnter={() =>
                      setSelectedPaletteIndex(index)
                    }
                    type="button"
                  >
                    <span className="palette-item-kind">
                      {item.kind === "quick-op"
                        ? "QUICK OP"
                        : "RECENT"}
                    </span>

                    <strong>{item.label}</strong>
                    <code>{item.meta}</code>
                  </button>
                ))
              )}
            </div>

            <footer className="palette-footer">
              <span>
                <kbd>↑</kbd>
                <kbd>↓</kbd> Navigate
              </span>

              <span>
                <kbd>Enter</kbd> Run
              </span>
            </footer>
          </section>
        </div>
      )}

      {isQuickOpsManagerOpen && (
        <div
          className="overlay-backdrop quick-ops-manager-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsQuickOpsManagerOpen(false);
              window.setTimeout(() => {
                focusActiveTerminal();
              }, 0);
            }
          }}
        >
          <section
            aria-label="Manage Quick Ops"
            aria-modal="true"
            className="quick-ops-manager"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span>QUICK OPS</span>
                <h2>Manage Commands</h2>
              </div>

              <button
                className="modal-close"
                onClick={() => setIsQuickOpsManagerOpen(false)}
                title="Close"
                type="button"
              >
                ×
              </button>
            </div>

            <div className="quick-ops-manager-toolbar">
              <p>
                Built-in commands can be hidden or duplicated.
                Custom and ATLAS commands can also be edited or deleted.
              </p>

              <button
                className="primary-action"
                onClick={openNewQuickOpEditor}
                type="button"
              >
                + New Quick Op
              </button>
            </div>

            <div className="quick-ops-manager-list">
              {visibleQuickCommands.map((item, index) => {
                const builtIn = isBuiltInQuickCommand(item);

                return (
                  <article
                    className="quick-ops-manager-item"
                    key={item.id}
                  >
                    <div className="quick-ops-manager-item-copy">
                      <div className="quick-ops-manager-item-heading">
                        <span className="command-category">
                          {item.category}
                        </span>

                        {builtIn && (
                          <span className="quick-op-badge">
                            BUILT-IN
                          </span>
                        )}
                      </div>

                      <strong>{item.label}</strong>
                      <code>{item.command}</code>
                    </div>

                    <div className="quick-ops-manager-item-actions">
                      <button
                        aria-label={`Move ${item.label} up`}
                        className="quick-op-small-action"
                        disabled={index === 0}
                        onClick={() => moveQuickOp(item.id, "up")}
                        title="Move up"
                        type="button"
                      >
                        ↑
                      </button>

                      <button
                        aria-label={`Move ${item.label} down`}
                        className="quick-op-small-action"
                        disabled={
                          index ===
                          visibleQuickCommands.length - 1
                        }
                        onClick={() =>
                          moveQuickOp(item.id, "down")
                        }
                        title="Move down"
                        type="button"
                      >
                        ↓
                      </button>

                      <button
                        className="quick-op-action-button"
                        onClick={() => duplicateQuickOp(item)}
                        type="button"
                      >
                        Duplicate
                      </button>

                      {!builtIn && (
                        <button
                          className="quick-op-action-button"
                          onClick={() => openQuickOpEditor(item)}
                          type="button"
                        >
                          Edit
                        </button>
                      )}

                      <button
                        className="quick-op-action-button"
                        onClick={() => hideQuickOp(item.id)}
                        type="button"
                      >
                        Hide
                      </button>

                      {!builtIn && (
                        <button
                          className="quick-op-action-button danger"
                          onClick={() =>
                            requestQuickOpDelete(item)
                          }
                          type="button"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>

            <div className="quick-ops-hidden-section">
              <div className="quick-ops-hidden-heading">
                <span>HIDDEN QUICK OPS</span>
                <small>
                  {hiddenQuickCommands.length} hidden
                </small>
              </div>

              {hiddenQuickCommands.length === 0 ? (
                <p className="quick-ops-empty-state">
                  Nothing is hidden.
                </p>
              ) : (
                <div className="quick-ops-hidden-list">
                  {hiddenQuickCommands.map((item) => (
                    <div
                      className="quick-ops-hidden-item"
                      key={item.id}
                    >
                      <div>
                        <span>{item.label}</span>
                        <code>{item.command}</code>
                      </div>

                      <div className="quick-ops-hidden-actions">
                        <button
                          className="quick-op-action-button"
                          onClick={() => restoreQuickOp(item.id)}
                          type="button"
                        >
                          Restore
                        </button>

                        {!isBuiltInQuickCommand(item) && (
                          <button
                            className="quick-op-action-button danger"
                            onClick={() =>
                              requestQuickOpDelete(item)
                            }
                            type="button"
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="modal-actions quick-ops-manager-footer">
              <button
                className="secondary-action"
                onClick={restoreBuiltInQuickOps}
                type="button"
              >
                Restore Built-ins
              </button>

              <button
                className="primary-action"
                onClick={() => {
                  setIsQuickOpsManagerOpen(false);
                  window.setTimeout(() => {
                    focusActiveTerminal();
                  }, 0);
                }}
                type="button"
              >
                Done
              </button>
            </div>
          </section>
        </div>
      )}

      {isQuickOpEditorOpen && (
        <div
          className="overlay-backdrop quick-op-editor-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setIsQuickOpEditorOpen(false);
              setQuickOpEditingId(null);
              setQuickOpDraft(createEmptyQuickOpDraft());
            }
          }}
        >
          <form
            aria-label={
              quickOpEditingId
                ? "Edit Quick Op"
                : "Create Quick Op"
            }
            className="quick-op-modal"
            onSubmit={saveQuickOp}
          >
            <div className="modal-heading">
              <div>
                <span>QUICK OPS</span>
                <h2>
                  {quickOpEditingId
                    ? "Edit Command"
                    : "New Command"}
                </h2>
              </div>

              <button
                className="modal-close"
                onClick={() => {
                  setIsQuickOpEditorOpen(false);
                  setQuickOpEditingId(null);
                  setQuickOpDraft(createEmptyQuickOpDraft());
                }}
                title="Close"
                type="button"
              >
                ×
              </button>
            </div>

            <label>
              Name
              <input
                autoFocus
                onChange={(event) =>
                  setQuickOpDraft((draft) => ({
                    ...draft,
                    label: event.target.value,
                  }))
                }
                placeholder="Start project server"
                value={quickOpDraft.label}
              />
            </label>

            <label>
              Command
              <input
                onChange={(event) =>
                  setQuickOpDraft((draft) => ({
                    ...draft,
                    command: event.target.value,
                  }))
                }
                placeholder="npm run dev"
                value={quickOpDraft.command}
              />
            </label>

            <label>
              Category
              <input
                onChange={(event) =>
                  setQuickOpDraft((draft) => ({
                    ...draft,
                    category: event.target.value,
                  }))
                }
                placeholder="PROJECT"
                value={quickOpDraft.category}
              />
            </label>

            <div className="modal-actions">
              <button
                className="secondary-action"
                onClick={() => {
                  setIsQuickOpEditorOpen(false);
                  setQuickOpEditingId(null);
                  setQuickOpDraft(createEmptyQuickOpDraft());
                }}
                type="button"
              >
                Cancel
              </button>

              <button className="primary-action" type="submit">
                {quickOpEditingId
                  ? "Save Changes"
                  : "Save Quick Op"}
              </button>
            </div>
          </form>
        </div>
      )}

      {quickOpPendingDelete && (
        <div
          className="overlay-backdrop quick-op-delete-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setQuickOpPendingDelete(null);
            }
          }}
        >
          <section
            aria-label="Delete Quick Op"
            aria-modal="true"
            className="quick-op-delete-modal"
            role="dialog"
          >
            <div className="modal-heading">
              <div>
                <span>QUICK OPS</span>
                <h2>Delete Custom Command?</h2>
              </div>

              <button
                className="modal-close"
                onClick={() => setQuickOpPendingDelete(null)}
                title="Close"
                type="button"
              >
                ×
              </button>
            </div>

            <p>
              This removes the Quick Op from NEXUS only. It does not
              run the command or change anything in your terminal.
            </p>

            <div className="quick-op-delete-preview">
              <strong>{quickOpPendingDelete.label}</strong>
              <code>{quickOpPendingDelete.command}</code>
            </div>

            <div className="modal-actions">
              <button
                className="secondary-action"
                onClick={() => setQuickOpPendingDelete(null)}
                type="button"
              >
                Cancel
              </button>

              <button
                className="danger-action"
                onClick={deleteQuickOp}
                type="button"
              >
                Delete Quick Op
              </button>
            </div>
          </section>
        </div>
      )}

      <LearnPanel
        onClose={() => {
          setIsLearnOpen(false);

          window.setTimeout(() => {
            focusActiveTerminal();
          }, 0);
        }}
        onRunCommand={(command) => {
          runActiveCommand(command);
        }}
        open={isLearnOpen}
      />

      <AtlasPanel
        onCaptureTerminalSelection={
          captureActiveTerminalSelection
        }
        onClose={closeAtlas}
        onRunCommand={runActiveCommand}
        onSaveQuickOp={saveAtlasQuickOp}
        open={isAtlasOpen}
        sessionId={activeTabId}
        sessionTitle={activeTabTitle}
      />
    </main>
  );
}

export default App;