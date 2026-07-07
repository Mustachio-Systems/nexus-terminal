import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { Terminal, type ITheme } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Channel, invoke } from "@tauri-apps/api/core";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";

import "@xterm/xterm/css/xterm.css";


type TerminalOutput = {
  data: string;
};

type TerminalPaneProps = {
  sessionId: string;
  onCommandSubmitted?: (command: string) => void;
};

export type TerminalPaneHandle = {
  runCommand: (command: string) => void;
  focus: () => void;

  /*
   * Re-measures the visible xterm viewport and sends the new dimensions to
   * the PTY. App.tsx calls this after a tab becomes active.
   */
  fit: () => void;

  /*
   * Returns only text the user actively selected in this terminal tab.
   * ATLAS uses this only after the user presses Capture Selected Text.
   */
  getSelectedText: () => string;
};

const THEME: ITheme = {
  background: "#060809",
  foreground: "#dfe8e1",
  cursor: "#f2b65c",
  cursorAccent: "#060809",
  selectionBackground: "rgba(242, 182, 92, 0.24)",

  black: "#080b0c",
  red: "#ef6b73",
  green: "#73db9e",
  yellow: "#f2b65c",
  blue: "#75b9ff",
  magenta: "#d7a4ff",
  cyan: "#79dce7",
  white: "#dce5df",

  brightBlack: "#64716a",
  brightRed: "#ff9399",
  brightGreen: "#98efb8",
  brightYellow: "#ffd08c",
  brightBlue: "#9dd0ff",
  brightMagenta: "#e8c4ff",
  brightCyan: "#a4eef5",
  brightWhite: "#ffffff",
};

const RESIZE_DEBOUNCE_MS = 80;

function normalizePastedText(text: string): string {
  return text.replace(/\r\n|\r|\n/g, "\r");
}

function controlKeyToTerminalData(event: KeyboardEvent): string | null {
  // Let Ctrl+V use the normal browser paste event.
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    event.key.toLowerCase() === "v"
  ) {
    return null;
  }

  // Ctrl+A through Ctrl+Z, Ctrl+[, Ctrl+\, Ctrl+], Ctrl+^, Ctrl+_
  if (
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    event.key.length === 1
  ) {
    const character = event.key.toUpperCase();
    const code = character.charCodeAt(0);

    if (code >= 64 && code <= 95) {
      return String.fromCharCode(code - 64);
    }
  }

  // Alt + a normal character becomes ESC followed by that character.
  if (
    event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    event.key.length === 1
  ) {
    return `\x1b${event.key}`;
  }

  switch (event.key) {
    case "Enter":
      return "\r";

    case "Backspace":
      return "\x7f";

    case "Tab":
      return event.shiftKey ? "\x1b[Z" : "\t";

    case "Escape":
      return "\x1b";

    case "ArrowUp":
      return "\x1b[A";

    case "ArrowDown":
      return "\x1b[B";

    case "ArrowRight":
      return "\x1b[C";

    case "ArrowLeft":
      return "\x1b[D";

    case "Home":
      return "\x1b[H";

    case "End":
      return "\x1b[F";

    case "Delete":
      return "\x1b[3~";

    case "PageUp":
      return "\x1b[5~";

    case "PageDown":
      return "\x1b[6~";

    case "Insert":
      return "\x1b[2~";

    case "F1":
      return "\x1bOP";

    case "F2":
      return "\x1bOQ";

    case "F3":
      return "\x1bOR";

    case "F4":
      return "\x1bOS";

    default:
      return null;
  }
}

export const TerminalPane = forwardRef<TerminalPaneHandle, TerminalPaneProps>(
  function TerminalPane({ sessionId, onCommandSubmitted }, ref) {
    const surfaceRef = useRef<HTMLDivElement | null>(null);
    const xtermHostRef = useRef<HTMLDivElement | null>(null);
    const inputProxyRef = useRef<HTMLTextAreaElement | null>(null);
    const visualCursorRef = useRef<HTMLSpanElement | null>(null);

    const terminalRef = useRef<Terminal | null>(null);
    const backendSessionIdRef = useRef<string | null>(null);
    const sessionReadyRef = useRef(false);
    const requestFitRef = useRef<(() => void) | null>(null);

    const focusInputProxy = () => {
      inputProxyRef.current?.focus({
        preventScroll: true,
      });
    };

    useImperativeHandle(
      ref,
      () => ({
        runCommand(command: string) {
          const terminal = terminalRef.current;
          const backendSessionId = backendSessionIdRef.current;
          const cleanCommand = command.trim();

          if (!terminal || !backendSessionId || !sessionReadyRef.current) {
            terminal?.writeln(
              "\x1b[33m[NEXUS] Terminal session is still starting...\x1b[0m",
            );
            return;
          }

          if (cleanCommand) {
            onCommandSubmitted?.(cleanCommand);
          }

          void invoke("write_terminal", {
            sessionId: backendSessionId,
            data: `${command}\r`,
          }).catch((error) => {
            terminal.writeln(
              `\r\n\x1b[31m[NEXUS] Could not send command: ${String(error)}\x1b[0m`,
            );
          });

          focusInputProxy();
        },

        focus() {
          focusInputProxy();
        },

        fit() {
          requestFitRef.current?.();
        },

        getSelectedText() {
          return terminalRef.current?.getSelection() ?? "";
        },
      }),
      [],
    );

    useEffect(() => {
      const xtermHost = xtermHostRef.current;
      const inputProxy = inputProxyRef.current;
      const surface = surfaceRef.current;

      if (!xtermHost || !inputProxy || !surface) {
        return;
      }

      let disposed = false;
      let composing = false;
      let resizeTimeout: ReturnType<typeof setTimeout> | null = null;
      let fitAnimationFrame: number | null = null;
      let scrollAnimationFrame: number | null = null;

      let typedCommand = "";

      const backendSessionId = `${sessionId}-${crypto.randomUUID()}`;

      backendSessionIdRef.current = backendSessionId;
      sessionReadyRef.current = false;

      const terminal = new Terminal({
        cursorBlink: true,
        cursorStyle: "bar",
        cursorWidth: 2,
        cursorInactiveStyle: "bar",

        // Keep this true because your hidden textarea handles typing.
        disableStdin: true,

        // Correct for real PTY output.
        convertEol: false,

        fontFamily:
          '"JetBrains Mono", "Cascadia Code", "Fira Code", monospace',
        fontSize: 14,
        fontWeight: "500",
        lineHeight: 1.35,
        scrollback: 10_000,
        allowProposedApi: false,
        theme: THEME,
      });

      const fitAddon = new FitAddon();

      terminal.loadAddon(fitAddon);
      terminal.loadAddon(new WebLinksAddon());
      terminal.open(xtermHost);

      terminalRef.current = terminal;

      const updateVisualCursor = () => {
        const cursor = visualCursorRef.current;
        const screen = xtermHost.querySelector(".xterm-screen") as HTMLElement | null;

        if (!cursor || !screen || disposed) {
          return;
        }

        const surfaceRect = surface.getBoundingClientRect();
        const screenRect = screen.getBoundingClientRect();

        if (
          terminal.cols <= 0 ||
          terminal.rows <= 0 ||
          screenRect.width <= 0 ||
          screenRect.height <= 0
        ) {
          cursor.style.opacity = "0";
          return;
        }

        const cellWidth = screenRect.width / terminal.cols;
        const cellHeight = screenRect.height / terminal.rows;

        const buffer = terminal.buffer.active;

        const cursorColumn = Math.max(
          0,
          Math.min(buffer.cursorX, terminal.cols - 1),
        );

        const cursorRow = Math.max(
          0,
          Math.min(buffer.cursorY, terminal.rows - 1),
        );

        const left =
          screenRect.left -
          surfaceRect.left +
          cursorColumn * cellWidth;

        const top =
          screenRect.top -
          surfaceRect.top +
          cursorRow * cellHeight;

        cursor.style.left = `${left}px`;
        cursor.style.top = `${top + cellHeight * 0.12}px`;
        cursor.style.height = `${cellHeight * 0.76}px`;
        cursor.style.opacity = "1";
      };

      const trackCommandInput = (data: string) => {
        const normalizedData = data.replace(/\n/g, "\r");

        if (normalizedData.includes("\r")) {
          const parts = normalizedData.split("\r");

          parts.forEach((part, index) => {
            if (/^[\x20-\x7e]*$/.test(part)) {
              typedCommand += part;
            }

            const isSubmittedCommand = index < parts.length - 1;

            if (isSubmittedCommand) {
              const command = typedCommand.trim();

              if (command) {
                onCommandSubmitted?.(command);
              }

              typedCommand = "";
            }
          });

          return;
        }

        if (data === "\x7f" || data === "\b") {
          typedCommand = typedCommand.slice(0, -1);
          return;
        }

        if (/^[\x20-\x7e]+$/.test(data)) {
          typedCommand += data;
        }
      };

      const copySelectedTerminalText = async () => {
        const selectedText = terminal.getSelection();

        if (!selectedText) {
          return;
        }

        try {
          await writeText(selectedText);
        } catch (error) {
          terminal.writeln(
            `\r\n\x1b[31m[NEXUS] Could not copy selected text: ${String(
              error,
            )}\x1b[0m`,
          );
        }
      };

      const keepInputVisible = () => {
        if (scrollAnimationFrame !== null) {
          window.cancelAnimationFrame(scrollAnimationFrame);
        }

        scrollAnimationFrame = window.requestAnimationFrame(() => {
          scrollAnimationFrame = null;

          if (disposed) {
            return;
          }

          /*
           * The hidden textarea is intentionally outside xterm's own input
           * flow. Keep the visible terminal at the prompt when the user
           * begins typing after looking at earlier scrollback.
           */
          terminal.scrollToBottom();
          updateVisualCursor();
        });
      };

      const sendToPty = (data: string) => {
        if (
          disposed ||
          !sessionReadyRef.current ||
          !backendSessionIdRef.current ||
          !data
        ) {
          return;
        }

        trackCommandInput(data);
        keepInputVisible();

        void invoke("write_terminal", {
          sessionId: backendSessionId,
          data,
        }).catch((error) => {
          if (!disposed) {
            terminal.writeln(
              `\r\n\x1b[31m[NEXUS] PTY input error: ${String(error)}\x1b[0m`,
            );
          }
        });
      };

      /*
       * The text proxy is cleared immediately after every input event.
       *
       * Example:
       * key c -> textarea value "c" -> send "c" -> clear
       * key l -> textarea value "l" -> send "l" -> clear
       *
       * This avoids the broken cumulative xterm/WebKit strings.
       */
      const flushInputProxy = () => {
        const value = inputProxy.value;

        if (!value) {
          return;
        }

        inputProxy.value = "";
        sendToPty(normalizePastedText(value));
      };

      const inputHandler = () => {
        if (disposed || composing) {
          return;
        }

        flushInputProxy();
      };

      const compositionStartHandler = () => {
        composing = true;
      };

      const compositionEndHandler = () => {
        composing = false;
        flushInputProxy();
      };

      const keyDownHandler = (event: KeyboardEvent) => {
        if (disposed || !sessionReadyRef.current) {
          return;
        }

        const primaryModifier = event.ctrlKey || event.metaKey;
        const normalizedKey = event.key.toLowerCase();

        /*
        * Ctrl + Shift + A
        * Select every line currently retained in the terminal buffer.
        */
        if (
          primaryModifier &&
          event.shiftKey &&
          !event.altKey &&
          normalizedKey === "a"
        ) {
          event.preventDefault();
          event.stopPropagation();

          terminal.selectAll();
          return;
        }

        /*
        * Ctrl + Shift + C always means copy.
        * Ctrl + C copies only when terminal text is selected.
        * Otherwise Ctrl + C remains the normal shell interrupt signal.
        */
        if (
          primaryModifier &&
          !event.altKey &&
          normalizedKey === "c"
        ) {
          if (terminal.hasSelection()) {
            event.preventDefault();
            event.stopPropagation();

            void copySelectedTerminalText();
            return;
          }

          if (event.shiftKey) {
            event.preventDefault();
            event.stopPropagation();
            return;
          }
        }

        /*
        * Plain printable characters are handled by the invisible textarea's
        * normal input event. Special keys and modifiers are handled here.
        */
        if (
          !event.ctrlKey &&
          !event.altKey &&
          !event.metaKey &&
          event.key.length === 1
        ) {
          return;
        }

        const terminalData = controlKeyToTerminalData(event);

        if (!terminalData) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        inputProxy.value = "";
        sendToPty(terminalData);
      };

      const pasteHandler = (event: ClipboardEvent) => {
        if (disposed || !sessionReadyRef.current) {
          return;
        }

        const pastedText = event.clipboardData?.getData("text/plain");

        if (!pastedText) {
          return;
        }

        event.preventDefault();
        event.stopPropagation();

        inputProxy.value = "";
        sendToPty(normalizePastedText(pastedText));
      };

      const clickHandler = () => {
        window.setTimeout(() => {
          if (!disposed) {
            focusInputProxy();
          }
        }, 0);
      };

      inputProxy.addEventListener("input", inputHandler);
      inputProxy.addEventListener(
        "compositionstart",
        compositionStartHandler,
      );
      inputProxy.addEventListener(
        "compositionend",
        compositionEndHandler,
      );
      inputProxy.addEventListener("keydown", keyDownHandler);
      inputProxy.addEventListener("paste", pasteHandler);

      surface.addEventListener("click", clickHandler);

      const resizeTerminal = () => {
        if (disposed || !sessionReadyRef.current) {
          return;
        }

        /*
         * Avoid fitting while a hidden tab or a collapsing panel temporarily
         * reports a zero-sized viewport. A later observer/focus event will
         * fit it once the tab is actually visible.
         */
        if (surface.clientWidth < 80 || surface.clientHeight < 80) {
          return;
        }

        try {
          fitAddon.fit();

          if (terminal.cols < 2 || terminal.rows < 2) {
            return;
          }

          void invoke("resize_terminal", {
            sessionId: backendSessionId,
            cols: terminal.cols,
            rows: terminal.rows,
          });

          window.requestAnimationFrame(updateVisualCursor);
        } catch {
          // Ignore temporary dimensions while the window is changing size.
        }
      };

      const scheduleResize = () => {
        if (resizeTimeout) {
          clearTimeout(resizeTimeout);
        }

        resizeTimeout = setTimeout(() => {
          if (fitAnimationFrame !== null) {
            window.cancelAnimationFrame(fitAnimationFrame);
          }

          fitAnimationFrame = window.requestAnimationFrame(() => {
            fitAnimationFrame = null;
            resizeTerminal();
          });
        }, RESIZE_DEBOUNCE_MS);
      };

      requestFitRef.current = scheduleResize;

      const resizeObserver = new ResizeObserver(scheduleResize);
      resizeObserver.observe(surface);
      resizeObserver.observe(xtermHost);

      const visualViewport = window.visualViewport;
      const visibilityChangeHandler = () => {
        if (document.visibilityState === "visible") {
          scheduleResize();
        }
      };

      window.addEventListener("resize", scheduleResize);
      window.addEventListener("focus", scheduleResize);
      visualViewport?.addEventListener("resize", scheduleResize);
      document.addEventListener("visibilitychange", visibilityChangeHandler);

      const cursorMoveDisposable = terminal.onCursorMove(() => {
        window.requestAnimationFrame(updateVisualCursor);
      });

      const renderDisposable = terminal.onRender(() => {
        window.requestAnimationFrame(updateVisualCursor);
      });

      const writeParsedDisposable = terminal.onWriteParsed(() => {
        window.requestAnimationFrame(updateVisualCursor);
      });

      const terminalResizeDisposable = terminal.onResize(() => {
        window.requestAnimationFrame(updateVisualCursor);
      });

      const outputChannel = new Channel<TerminalOutput>();

      outputChannel.onmessage = (message) => {
        if (disposed) {
          return;
        }

        terminal.write(message.data, () => {
          window.requestAnimationFrame(updateVisualCursor);
        });
      };

      const startTerminal = async () => {
        try {
          fitAddon.fit();

          await invoke("start_terminal", {
            sessionId: backendSessionId,
            shell: "/usr/bin/fish",
            output: outputChannel,
          });

          if (disposed) {
            return;
          }

          sessionReadyRef.current = true;
          resizeTerminal();

          window.requestAnimationFrame(updateVisualCursor);
          focusInputProxy();
        } catch (error) {
          if (disposed) {
            return;
          }

          terminal.writeln(
            "\x1b[31m[NEXUS] Could not start terminal session.\x1b[0m",
          );

          terminal.writeln(
            `\x1b[31m${String(error)}\x1b[0m`,
          );
        }
      };

      void startTerminal();

      return () => {
        disposed = true;
        sessionReadyRef.current = false;

        if (resizeTimeout) {
          clearTimeout(resizeTimeout);
        }

        if (fitAnimationFrame !== null) {
          window.cancelAnimationFrame(fitAnimationFrame);
        }

        if (scrollAnimationFrame !== null) {
          window.cancelAnimationFrame(scrollAnimationFrame);
        }

        if (requestFitRef.current === scheduleResize) {
          requestFitRef.current = null;
        }

        window.removeEventListener("resize", scheduleResize);
        window.removeEventListener("focus", scheduleResize);
        visualViewport?.removeEventListener("resize", scheduleResize);
        document.removeEventListener(
          "visibilitychange",
          visibilityChangeHandler,
        );

        inputProxy.removeEventListener("input", inputHandler);
        inputProxy.removeEventListener(
          "compositionstart",
          compositionStartHandler,
        );
        inputProxy.removeEventListener(
          "compositionend",
          compositionEndHandler,
        );
        inputProxy.removeEventListener("keydown", keyDownHandler);
        inputProxy.removeEventListener("paste", pasteHandler);

        surface.removeEventListener("click", clickHandler);

        cursorMoveDisposable.dispose();
        renderDisposable.dispose();
        writeParsedDisposable.dispose();
        terminalResizeDisposable.dispose();

        resizeObserver.disconnect();
        terminal.dispose();

        if (terminalRef.current === terminal) {
          terminalRef.current = null;
        }

        if (backendSessionIdRef.current === backendSessionId) {
          backendSessionIdRef.current = null;
        }

        void invoke("close_terminal", {
          sessionId: backendSessionId,
        });
      };
    }, [sessionId]);

    return (
      <div ref={surfaceRef} className="terminal-surface">
        <div ref={xtermHostRef} className="xterm-host" />

        <span
          ref={visualCursorRef}
          aria-hidden="true"
          className="nexus-visual-cursor"
        />

        <textarea
          ref={inputProxyRef}
          aria-label="NEXUS terminal keyboard input"
          autoCapitalize="off"
          autoCorrect="off"
          className="terminal-input-proxy"
          spellCheck={false}
        />
      </div>
    );
  },
);