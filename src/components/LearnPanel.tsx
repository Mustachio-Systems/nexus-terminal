import {
  type FormEvent,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  Channel,
  invoke,
} from "@tauri-apps/api/core";

type LearnPanelProps = {
  open: boolean;
  onClose: () => void;
  onRunCommand: (command: string) => void;
};

type Lesson = {
  title: string;
  category: string;
  description: string;
  command: string;
  risk: "SAFE" | "CAUTION";
};

type LearnStreamEvent =
  | {
      event: "started";
      data: {
        model: string;
      };
    }
  | {
      event: "delta";
      data: {
        text: string;
      };
    }
  | {
      event: "complete";
      data: {
        model: string;
        elapsedMs?: number | null;
      };
    }
  | {
      event: "error";
      data: {
        message: string;
      };
    };

const MODEL_STORAGE_KEY = "nexus.learn.selected-model";

type SuggestedCommand = {
  id: string;
  command: string;
  risk: "REVIEW" | "CAUTION";
};

const COMMAND_FENCE_PATTERN =
  /```(?:bash|sh|shell|fish|zsh)\s*\n([\s\S]*?)```/gi;

function getCommandRisk(
  command: string,
): SuggestedCommand["risk"] {
  const cautionPatterns = [
    /\bsudo\b/i,
    /\b(dnf|flatpak)\s+(install|remove|upgrade|update|autoremove)\b/i,
    /\b(systemctl|service)\s+(start|stop|restart|reload|enable|disable|mask|unmask)\b/i,
    /\b(rm|shred|wipefs|mkfs|dd|fdisk|parted)\b/i,
    /\b(chmod|chown|useradd|userdel|usermod|passwd)\b/i,
    /\b(reboot|shutdown|poweroff|halt)\b/i,
    /\bcurl\b.*\|\s*(bash|sh|fish|zsh)\b/i,
    /\bfirewall-cmd\b/i,
    /\bnmcli\b/i,
  ];

  return cautionPatterns.some((pattern) => pattern.test(command))
    ? "CAUTION"
    : "REVIEW";
}

function extractSuggestedCommands(
  markdown: string,
): SuggestedCommand[] {
  const commandBlocks = Array.from(
    markdown.matchAll(
      new RegExp(COMMAND_FENCE_PATTERN.source, "gi"),
    ),
  );

  const seenCommands = new Set<string>();
  const suggestions: SuggestedCommand[] = [];

  commandBlocks.forEach((match, index) => {
    const command = match[1]
      .replace(/\r/g, "")
      .trim();

    if (
      !command ||
      command.length > 4_000 ||
      seenCommands.has(command)
    ) {
      return;
    }

    seenCommands.add(command);

    suggestions.push({
      id: `${index}-${command}`,
      command,
      risk: getCommandRisk(command),
    });
  });

  return suggestions;
}

function removeCommandBlocksForDisplay(
  markdown: string,
): string {
  const withoutCompleteBlocks = markdown.replace(
    new RegExp(COMMAND_FENCE_PATTERN.source, "gi"),
    "",
  );

  /*
   * While Ollama is streaming an unfinished ```bash block,
   * hide it until the closing ``` arrives and the Run card appears.
   */
  const unfinishedFenceIndex =
    withoutCompleteBlocks.lastIndexOf("```");

  const cleanText =
    unfinishedFenceIndex >= 0
      ? withoutCompleteBlocks.slice(0, unfinishedFenceIndex)
      : withoutCompleteBlocks;

  return cleanText
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const quickLessons: Lesson[] = [
  {
    title: "Update Fedora",
    category: "SYSTEM",
    description:
      "Refresh repositories and install available system updates.",
    command: "sudo dnf upgrade --refresh",
    risk: "CAUTION",
  },
  {
    title: "Check failed services",
    category: "DIAGNOSTICS",
    description:
      "List services that failed to start correctly.",
    command: "systemctl --failed",
    risk: "SAFE",
  },
  {
    title: "Check boot errors",
    category: "DIAGNOSTICS",
    description:
      "Show high-priority errors from the current boot.",
    command: "journalctl -p 3 -xb",
    risk: "SAFE",
  },
  {
    title: "Find large folders",
    category: "STORAGE",
    description:
      "Show the twenty largest items in your home folder.",
    command: "du -ah ~ | sort -hr | head -n 20",
    risk: "SAFE",
  },
];

export function LearnPanel({
  open,
  onClose,
  onRunCommand,
}: LearnPanelProps) {
  const [models, setModels] = useState<string[]>([]);
  const [selectedModel, setSelectedModel] = useState("");
  const [question, setQuestion] = useState("");

  const [answer, setAnswer] = useState("");
  const [answerModel, setAnswerModel] = useState("");
  const [elapsedMs, setElapsedMs] = useState<number | null>(
    null,
  );

  const [error, setError] = useState("");
  const [loadingModels, setLoadingModels] = useState(false);
  const [isStreaming, setIsStreaming] = useState(false);
  const [pendingCommand, setPendingCommand] =
  useState<SuggestedCommand | null>(null);

  /*
   * Prevent an older stream from changing the UI after:
   * - the user closes Learn
   * - the user starts a newer question
   */
  const activeRequestIdRef = useRef(0);

  const refreshModels = async () => {
    setLoadingModels(true);
    setError("");

    try {
      const foundModels = await invoke<string[]>(
        "ollama_models",
      );

      setModels(foundModels);

      const savedModel = localStorage.getItem(
        MODEL_STORAGE_KEY,
      );

      setSelectedModel((currentModel) => {
        if (foundModels.includes(currentModel)) {
          return currentModel;
        }

        if (
          savedModel &&
          foundModels.includes(savedModel)
        ) {
          return savedModel;
        }

        return foundModels[0] ?? "";
      });

      if (foundModels.length === 0) {
        setError(
          "No local Ollama models found. Pull a model, then press Refresh.",
        );
      }
    } catch (requestError) {
      setModels([]);
      setSelectedModel("");
      setError(String(requestError));
    } finally {
      setLoadingModels(false);
    }
  };

  useEffect(() => {
    if (open) {
      void refreshModels();
      return;
    }

    /*
     * Ignore updates from a stream after the Learn panel closes.
     */
    activeRequestIdRef.current += 1;
    setIsStreaming(false);
  }, [open]);

  useEffect(() => {
    if (selectedModel) {
      localStorage.setItem(
        MODEL_STORAGE_KEY,
        selectedModel,
      );
    }
  }, [selectedModel]);

  const suggestedCommands = useMemo(() => {
    return extractSuggestedCommands(answer);
  }, [answer]);

  const answerForDisplay = useMemo(() => {
    return removeCommandBlocksForDisplay(answer);
  }, [answer]);

  const runPendingCommand = () => {
    if (!pendingCommand) {
      return;
    }

    /*
    * This sends the exact reviewed command to the active NEXUS tab.
    * It does not run anything until the user confirms here.
    */
    onRunCommand(pendingCommand.command);

    setPendingCommand(null);

    /*
    * Close Learn so the user immediately sees the command output.
    * App.tsx already restores focus to the active terminal.
    */
    onClose();
  };

  const askQuestion = async (
    event: FormEvent<HTMLFormElement>,
  ) => {
    event.preventDefault();

    const cleanQuestion = question.trim();

    if (
      !cleanQuestion ||
      !selectedModel ||
      isStreaming
    ) {
      return;
    }

    const requestId = activeRequestIdRef.current + 1;
    activeRequestIdRef.current = requestId;

    setAnswer("");
    setAnswerModel(selectedModel);
    setElapsedMs(null);
    setError("");
    setPendingCommand(null);
    setIsStreaming(true);

    const onEvent = new Channel<LearnStreamEvent>();

    onEvent.onmessage = (message) => {
      /*
       * Ignore response fragments from an older request.
       */
      if (requestId !== activeRequestIdRef.current) {
        return;
      }

      switch (message.event) {
        case "started":
          setAnswerModel(message.data.model);
          break;

        case "delta":
          /*
           * Ollama sends a small text fragment at a time.
           * This appends it directly to the visible answer.
           */
          setAnswer((currentAnswer) => {
            return currentAnswer + message.data.text;
          });
          break;

        case "complete":
          setAnswerModel(message.data.model);
          setElapsedMs(message.data.elapsedMs ?? null);
          setIsStreaming(false);
          break;

        case "error":
          setError(message.data.message);
          setIsStreaming(false);
          break;
      }
    };

    try {
      await invoke("stream_ollama_learn", {
        model: selectedModel,
        question: cleanQuestion,
        onEvent,
      });
    } catch (requestError) {
      if (requestId !== activeRequestIdRef.current) {
        return;
      }

      setError(String(requestError));
      setIsStreaming(false);
    }
  };

  if (!open) {
    return null;
  }

  return (
    <div
      className="learn-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <aside className="learn-panel">
        <header className="learn-header">
          <div>
            <span>NEXUS LEARN</span>
            <h2>Local Fedora Help</h2>
            <p>
              Trusted help cards + live local Ollama responses.
            </p>
          </div>

          <button
            className="learn-close"
            onClick={onClose}
            title="Close Learn"
            type="button"
          >
            ×
          </button>
        </header>

        <section className="learn-model-row">
          <label>
            LOCAL MODEL

            <select
              disabled={
                loadingModels ||
                models.length === 0 ||
                isStreaming
              }
              onChange={(event) => {
                setSelectedModel(event.target.value);
              }}
              value={selectedModel}
            >
              {models.length === 0 ? (
                <option value="">
                  No local model detected
                </option>
              ) : (
                models.map((model) => (
                  <option key={model} value={model}>
                    {model}
                  </option>
                ))
              )}
            </select>
          </label>

          <button
            className="learn-refresh"
            disabled={loadingModels || isStreaming}
            onClick={() => void refreshModels()}
            type="button"
          >
            {loadingModels ? "CHECKING..." : "REFRESH"}
          </button>
        </section>

        <section className="learn-section">
          <div className="learn-section-heading">
            <span>QUICK LESSONS</span>
            <small>Trusted built-in commands</small>
          </div>

          <div className="learn-cards">
            {quickLessons.map((lesson) => (
              <article
                className="learn-card"
                key={lesson.title}
              >
                <div className="learn-card-topline">
                  <span>{lesson.category}</span>

                  <strong
                    className={
                      lesson.risk === "SAFE"
                        ? "risk-safe"
                        : "risk-caution"
                    }
                  >
                    {lesson.risk}
                  </strong>
                </div>

                <h3>{lesson.title}</h3>

                <p>{lesson.description}</p>

                <code>{lesson.command}</code>

                <button
                  onClick={() => {
                    onRunCommand(lesson.command);
                  }}
                  type="button"
                >
                  RUN IN TERMINAL
                </button>
              </article>
            ))}
          </div>
        </section>

        <section className="learn-section">
          <div className="learn-section-heading">
            <span>ASK LOCAL AI</span>
            <small>
              Live response · no automatic command execution
            </small>
          </div>

          <form onSubmit={askQuestion}>
            <textarea
              disabled={isStreaming}
              onChange={(event) => {
                setQuestion(event.target.value);
              }}
              placeholder="Example: Why did a Fedora service fail after boot?"
              value={question}
            />

            <div className="learn-ask-actions">
              <span>
                {selectedModel
                  ? `Using ${selectedModel}`
                  : "Choose a local model"}
              </span>

              <button
                disabled={
                  isStreaming ||
                  !selectedModel ||
                  !question.trim()
                }
                type="submit"
              >
                {isStreaming
                  ? "STREAMING..."
                  : "ASK NEXUS"}
              </button>
            </div>
          </form>
        </section>

        {(isStreaming || answer) && (
          <section className="learn-answer">
            <div className="learn-answer-heading">
              <span>
                {isStreaming
                  ? "LIVE RESPONSE"
                  : "LOCAL RESPONSE"}
              </span>

              <small>
                {answerModel || selectedModel}
                {elapsedMs !== null
                  ? ` · ${elapsedMs} ms`
                  : ""}
              </small>
            </div>

            <pre>
              {answerForDisplay ||
                (isStreaming
                  ? "NEXUS is preparing a local response..."
                  : "NEXUS returned command suggestions below.")}
            </pre>

            {suggestedCommands.length > 0 && (
              <div className="learn-command-suggestions">
                <div className="learn-command-heading">
                  <span>MODEL COMMAND SUGGESTIONS</span>
                  <small>Review before execution</small>
                </div>

                {suggestedCommands.map((suggestion) => (
                  <article
                    className="learn-command-card"
                    key={suggestion.id}
                  >
                    <div className="learn-command-card-topline">
                      <span>LOCAL AI SUGGESTION</span>

                      <strong
                        className={
                          suggestion.risk === "CAUTION"
                            ? "command-risk-caution"
                            : "command-risk-review"
                        }
                      >
                        {suggestion.risk}
                      </strong>
                    </div>

                    <pre>{suggestion.command}</pre>

                    <button
                      className={
                        suggestion.risk === "CAUTION"
                          ? "learn-command-run caution"
                          : "learn-command-run"
                      }
                      disabled={isStreaming}
                      onClick={() => {
                        setPendingCommand(suggestion);
                      }}
                      type="button"
                    >
                      {isStreaming
                        ? "WAIT FOR RESPONSE"
                        : "REVIEW & RUN"}
                    </button>
                  </article>
                ))}
              </div>
            )}

            {isStreaming ? (
              <p className="learn-stream-status">
                <span className="learn-stream-dot" />
                STREAMING FROM LOCAL OLLAMA
              </p>
            ) : (
              <p className="learn-answer-note">
                Model commands are suggestions only. Review them
                before choosing to run anything.
              </p>
            )}
          </section>
        )}

        {error && (
          <section className="learn-error">
            <strong>LOCAL AI STATUS</strong>
            <p>{error}</p>
          </section>
        )}
        </aside>
            {pendingCommand && (
        <div
          className="learn-command-confirm-backdrop"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              setPendingCommand(null);
            }
          }}
        >
          <section
            className="learn-command-confirm"
            onMouseDown={(event) => {
              event.stopPropagation();
            }}
          >
            <div className="learn-command-confirm-heading">
              <div>
                <span>ACTIVE TERMINAL COMMAND</span>
                <h3>
                  Run this in the current NEXUS tab?
                </h3>
              </div>

              <strong
                className={
                  pendingCommand.risk === "CAUTION"
                    ? "command-risk-caution"
                    : "command-risk-review"
                }
              >
                {pendingCommand.risk}
              </strong>
            </div>

            <p>
              This sends the exact command below to your
              active terminal. NEXUS will not change it.
            </p>

            <pre>{pendingCommand.command}</pre>

            <div className="learn-command-confirm-actions">
              <button
                className="learn-command-cancel"
                onClick={() => {
                  setPendingCommand(null);
                }}
                type="button"
              >
                CANCEL
              </button>

              <button
                className={
                  pendingCommand.risk === "CAUTION"
                    ? "learn-command-confirm-run caution"
                    : "learn-command-confirm-run"
                }
                onClick={runPendingCommand}
                type="button"
              >
                RUN IN ACTIVE TAB
              </button>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}