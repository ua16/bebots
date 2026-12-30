import { X } from "lucide-react";
import { useEffect, useId, useRef, type ReactNode } from "react";

export type DialogSize = "sm" | "md" | "lg";

interface DialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly size?: DialogSize;
  readonly showClose?: boolean;
  readonly children?: ReactNode;
  readonly onClose: () => void;
}

const dialogStack: string[] = [];

function pushDialog(id: string) {
  const i = dialogStack.indexOf(id);
  if (i >= 0) dialogStack.splice(i, 1);
  dialogStack.push(id);
}

function popDialog(id: string) {
  const i = dialogStack.indexOf(id);
  if (i >= 0) dialogStack.splice(i, 1);
}

function isTopmost(id: string) {
  return dialogStack[dialogStack.length - 1] === id;
}

/** Modal dialog: blurs and dims the rest of the UI; Escape / backdrop dismiss. */
export function Dialog({
  open,
  title,
  size = "sm",
  showClose = false,
  children,
  onClose,
}: DialogProps) {
  const titleId = useId();
  const dialogId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    pushDialog(dialogId);
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (!isTopmost(dialogId)) return;
      e.stopPropagation();
      onCloseRef.current();
    };
    window.addEventListener("keydown", key, true);
    const previouslyFocused = document.activeElement;
    panelRef.current?.focus();
    return () => {
      window.removeEventListener("keydown", key, true);
      popDialog(dialogId);
      if (previouslyFocused instanceof HTMLElement) previouslyFocused.focus();
    };
  }, [open, dialogId]);

  if (!open) return null;

  const stackIndex = Math.max(0, dialogStack.indexOf(dialogId));

  return (
    <div
      className="dialog-overlay"
      role="presentation"
      style={{ zIndex: 50 + stackIndex }}
      onMouseDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (!isTopmost(dialogId)) return;
        onClose();
      }}
    >
      <section
        ref={panelRef}
        className={`dialog-panel dialog-panel-${size}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="dialog-head">
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {showClose ? (
            <button
              type="button"
              className="icon-pill-button"
              aria-label={`Close ${title}`}
              onClick={onClose}
            >
              <X size={18} strokeWidth={2.1} aria-hidden />
            </button>
          ) : null}
        </div>
        <div className="dialog-scroll">{children}</div>
      </section>
    </div>
  );
}
