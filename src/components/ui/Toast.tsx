import { CircleAlert, CircleCheck, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { Button, IconButton } from "./Button";

export interface NoticeAction {
  label: string;
  run: () => void;
}

/** A short report of what an action did, with the follow-up steps it offers. */
export interface Notice {
  tone: "ok" | "warn" | "error";
  text: string;
  actions?: NoticeAction[];
}

const TONE = {
  ok: { icon: CircleCheck, colour: "text-success", word: "Done" },
  warn: { icon: TriangleAlert, colour: "text-warn", word: "Check" },
  error: { icon: CircleAlert, colour: "text-danger", word: "Error" },
} as const;

/** A success report goes away by itself; warnings and errors stay until dismissed. */
const AUTO_DISMISS_MS = 9000;

interface ToastProps {
  notice: Notice;
  onDismiss: () => void;
}

/**
 * The report of the last action, shown above the status bar. It is announced
 * to assistive technology and never takes the focus.
 */
export function Toast({ notice, onDismiss }: ToastProps) {
  const tone = TONE[notice.tone];
  const Icon = tone.icon;
  const hovered = useRef(false);

  useEffect(() => {
    if (notice.tone !== "ok") {
      return;
    }
    const timer = window.setInterval(() => {
      if (!hovered.current) {
        onDismiss();
      }
    }, AUTO_DISMISS_MS);
    return () => window.clearInterval(timer);
  }, [notice, onDismiss]);

  return (
    <div
      role={notice.tone === "error" ? "alert" : "status"}
      onPointerEnter={() => {
        hovered.current = true;
      }}
      onPointerLeave={() => {
        hovered.current = false;
      }}
      className="pointer-events-auto flex w-[min(30rem,calc(100vw-2rem))] animate-rise items-start gap-3 rounded-xl border border-line bg-surface p-3 shadow-pop"
    >
      <Icon size={16} aria-hidden="true" className={`mt-0.5 shrink-0 ${tone.colour}`} />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] break-words">
          <span className="sr-only">{tone.word}: </span>
          {notice.text}
        </p>
        {notice.actions && notice.actions.length > 0 && (
          <div className="mt-2 flex flex-wrap gap-2">
            {notice.actions.map((action) => (
              <Button key={action.label} size="sm" onClick={action.run}>
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <IconButton icon={X} label="Dismiss" size="sm" onClick={onDismiss} className="-mt-1 -mr-1" />
    </div>
  );
}
