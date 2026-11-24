import { Bell, Bot, ChevronRight, User, Wrench } from "lucide-react";
import { createContext, type ReactNode, useContext } from "react";
import { Badge } from "../../components/ui/Badge";
import type { SessionTurn } from "../../lib/api";
import { formatTime, plural } from "../../lib/format";
import { shortGiven } from "./sessionText";

/** Who answers in a conversation, and the program that keeps it: they differ by tool. */
export interface Speaker {
  assistant: string;
  program: string;
}

const CLAUDE: Speaker = { assistant: "Claude", program: "Claude Code" };

/** The speaker of a session, from the tool it belongs to. `name` is the tool's name as the core gives it. */
export function speakerOf(provider: string | undefined, name: string | undefined): Speaker {
  if (!provider || provider === "claude" || !name) {
    return CLAUDE;
  }
  // Where a tool's name has more than one word, the first is who answers.
  return { assistant: name.split(" ")[0], program: name };
}

/** The speaker of the conversation that is being read. */
export const SpeakerContext = createContext<Speaker>(CLAUDE);

/** The local `YYYY-MM-DD HH:MM` of a record, or null when the transcript gives no usable time. */
export function localTime(at: string | null): string | null {
  const ms = at === null ? Number.NaN : Date.parse(at);
  return Number.isFinite(ms) ? formatTime(ms) : null;
}

/** The time of day at the end of an entry's first line. The date is in the tooltip and in the day headings. */
export function Stamp({ at }: { at: string | null }) {
  const full = localTime(at);
  if (full === null || at === null) {
    return null;
  }
  return (
    <time dateTime={at} title={full} className="shrink-0 pl-2 text-[11px] font-normal text-dim">
      {full.slice(11)}
    </time>
  );
}

export function LeftOut({ count }: { count: number }) {
  if (count <= 0) {
    return null;
  }
  return <p className="mt-1 text-[11px] text-dim">{plural(count, "more character")} not shown.</p>;
}

const SPEECH = "text-[13px] leading-relaxed break-words whitespace-pre-wrap";
const WHO = "mb-1 flex items-center gap-1.5 text-xs font-medium";

/** What a tool was given and what came back, written out. */
export function ToolDetail({ turn }: { turn: SessionTurn }) {
  const result = turn.result ?? "";
  return (
    <div className="space-y-1.5 text-xs text-dim">
      {turn.text !== "" && (
        <p className="break-words whitespace-pre-wrap">
          <span className="font-medium">Given: </span>
          {turn.text}
        </p>
      )}
      <LeftOut count={turn.omitted} />
      {result !== "" && (
        <>
          <p className="font-medium">{turn.failed ? "It failed with:" : "It returned:"}</p>
          <pre className="overflow-x-auto rounded-md border border-line bg-raised p-2 text-[12px] leading-relaxed break-words whitespace-pre-wrap text-fg">
            {result}
          </pre>
          <LeftOut count={turn.resultOmitted} />
        </>
      )}
      {result === "" && turn.result === null && <p>No result is recorded for this call.</p>}
    </div>
  );
}

/** A tool the assistant called. One quiet line; what came back opens underneath. */
function ToolLine({ turn }: { turn: SessionTurn }) {
  const line = (
    <>
      <Wrench size={12} aria-hidden="true" className="shrink-0" />
      <span className="shrink-0 font-medium text-fg">{turn.label ?? "Tool result"}</span>
      {turn.text && (
        <span className="min-w-0 truncate" title={turn.text}>
          {shortGiven(turn.text)}
        </span>
      )}
      {turn.failed && <Badge tone="danger">Failed</Badge>}
      <span className="ml-auto" />
      <Stamp at={turn.timestamp} />
    </>
  );
  if ((turn.result ?? "") === "" && turn.text === "") {
    return <p className="flex items-center gap-1.5 py-0.5 pr-3 pl-[30px] text-xs text-dim">{line}</p>;
  }
  // The line is cut to fit; opened, it shows what the tool was given in full, and what came back.
  return (
    <details className="group px-3 text-xs text-dim">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded py-0.5 hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronRight size={12} aria-hidden="true" className="shrink-0 transition-transform duration-150 group-open:rotate-90" />
        {line}
      </summary>
      <div className="mt-1 ml-[18px]">
        <ToolDetail turn={turn} />
      </div>
    </details>
  );
}

/** What opens an exchange: the user's prompt in a box, or a notice Claude Code sent in the user's place. */
export function Opener({ turn, aside }: { turn: SessionTurn; aside?: ReactNode }) {
  const mine = turn.role === "user";
  return (
    <div className={`rounded-lg border px-3 py-2.5 ${mine ? "border-line bg-raised" : "border-dashed border-line"}`}>
      <p className={WHO}>
        {mine ? <User size={13} aria-hidden="true" /> : <Bell size={13} aria-hidden="true" className="text-dim" />}
        <span className={mine ? undefined : "text-dim"}>{mine ? "You" : (turn.label ?? "Notice")}</span>
        {!mine && <span className="font-normal text-dim">(not typed by you)</span>}
        <span className="ml-auto flex min-w-0 items-center gap-1.5">{aside}</span>
        <Stamp at={turn.timestamp} />
      </p>
      <p className={`${SPEECH} ${mine ? "" : "text-dim"}`}>{turn.text}</p>
      <LeftOut count={turn.omitted} />
    </div>
  );
}

/** One entry. Who it comes from is always written out; the box and the icon only add to that. */
export function Entry({ turn }: { turn: SessionTurn }) {
  const { assistant } = useContext(SpeakerContext);
  switch (turn.role) {
    case "user":
    case "notice":
      return <Opener turn={turn} />;
    case "assistant":
      return (
        <div className="px-3 py-1">
          <p className={WHO}>
            <Bot size={13} aria-hidden="true" />
            {assistant}
            {turn.failed && <Badge tone="danger">Error</Badge>}
            <span className="ml-auto" />
            <Stamp at={turn.timestamp} />
          </p>
          <p className={SPEECH}>{turn.text}</p>
          <LeftOut count={turn.omitted} />
        </div>
      );
    case "tool":
      return <ToolLine turn={turn} />;
    case "note":
      return (
        <div className="px-3 text-xs text-dim">
          <p className="flex items-baseline gap-1.5">
            <span className="shrink-0 font-medium">{turn.label ?? "Note"}</span>
            {turn.text === "" && turn.label === "Thinking" && <span>(not shown)</span>}
            <span className="ml-auto" />
            <Stamp at={turn.timestamp} />
          </p>
          {turn.text !== "" && <p className="mt-0.5 break-words whitespace-pre-wrap italic">{turn.text}</p>}
          <LeftOut count={turn.omitted} />
        </div>
      );
    case "done":
      // The mark that the work ended is shown as the exchange's duration, not as an entry.
      return null;
  }
}
