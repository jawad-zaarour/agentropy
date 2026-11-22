import { type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes, type TextareaHTMLAttributes, useId } from "react";

const CONTROL =
  "w-full rounded-md border border-line-strong bg-surface text-[13px] text-fg placeholder:text-dim/80 transition-colors duration-150 read-only:bg-raised read-only:text-dim disabled:bg-raised disabled:text-dim";

interface FieldProps {
  label: string;
  /** Marks the field as required, in words rather than colour. */
  required?: boolean;
  /** Help shown under the control. */
  hint?: ReactNode;
  /** What is wrong with the current value, shown under the control. */
  error?: string | null;
  className?: string;
  /** Receives the id to put on the control, so the label is tied to it. */
  children: (id: string, describedBy: string | undefined) => ReactNode;
}

/** A labelled form control with its hint and its error in a predictable place. */
export function Field({ label, required = false, hint, error, className = "", children }: FieldProps) {
  const id = useId();
  const noteId = `${id}-note`;
  const hasNote = Boolean(error) || Boolean(hint);
  return (
    <div className={`min-w-0 ${className}`}>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-dim">
        {label}
        {required && <span className="text-fg"> (required)</span>}
      </label>
      {children(id, hasNote ? noteId : undefined)}
      {hasNote && (
        <p id={noteId} role={error ? "alert" : undefined} className={`mt-1 text-xs ${error ? "text-danger" : "text-dim"}`}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

export function Input({ className = "", ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return <input spellCheck={false} autoComplete="off" className={`h-8 px-2.5 ${CONTROL} ${className}`} {...rest} />;
}

export function Select({ className = "", children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={`h-8 px-2 ${CONTROL} ${className}`} {...rest}>
      {children}
    </select>
  );
}

export function Textarea({ className = "", ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea spellCheck={false} className={`resize-y p-2.5 leading-relaxed ${CONTROL} ${className}`} {...rest} />;
}

interface CheckboxProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}

export function Checkbox({ checked, onChange, children, disabled = false }: CheckboxProps) {
  return (
    <label className={`flex items-start gap-2 text-[13px] ${disabled ? "text-dim" : "cursor-pointer"}`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-[3px] shrink-0"
      />
      <span className="min-w-0">{children}</span>
    </label>
  );
}
