import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { Badge } from "../../components/ui/Badge";
import type { SessionTurn } from "../../lib/api";
import { formatCount, formatDuration, formatTime, plural } from "../../lib/format";
import { Entry, Opener } from "./sessionParts";
import type { Exchange, Placed } from "./timeline";

/** More steps than this between a prompt and its answer are folded into one line. */
const FOLD_ABOVE = 8;

export function entryMatches(turn: SessionTurn, needle: string): boolean {
  return `${turn.label ?? ""}\n${turn.text}\n${turn.result ?? ""}`.toLowerCase().includes(needle);
}

/** How long the work on a prompt took, beside the prompt. */
function Took({ exchange }: { exchange: Exchange }) {
  return (
    <>
      {exchange.interrupted && <Badge tone="warn">Interrupted</Badge>}
      {exchange.failed > 0 && <Badge tone="danger">{formatCount(exchange.failed)} failed</Badge>}
      {exchange.steps.length > 0 && exchange.durationMs !== null && (
        <span
          className="shrink-0 text-[11px] font-normal text-dim"
          title={exchange.finished ? "From the prompt to the end of the work" : "From the prompt to the last step: no end is recorded"}
        >
          took {formatDuration(exchange.durationMs)}
        </span>
      )}
    </>
  );
}

function EntryList({ items }: { items: Placed[] }) {
  return (
    <ol className="space-y-2.5">
      {items.map((item) => (
        <li key={item.place}>
          <Entry turn={item.entry} />
        </li>
      ))}
    </ol>
  );
}

/** The steps between a prompt and its answer, as one line that opens. They are only put on the page when it is opened. */
function Fold({ items }: { items: Placed[] }) {
  const [open, setOpen] = useState(false);
  const tools = items.filter((item) => item.entry.role === "tool").length;
  const failed = items.filter((item) => item.entry.failed).length;
  return (
    <div>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((before) => !before)}
        className="flex w-full items-center gap-1.5 rounded-md px-3 py-1 text-left text-xs text-dim hover:bg-raised hover:text-fg"
      >
        <ChevronRight size={12} aria-hidden="true" className={`shrink-0 transition-transform duration-150 ${open ? "rotate-90" : ""}`} />
        <span className="font-medium">{plural(items.length, "step")}</span>
        <span>
          {plural(tools, "tool call")}
          {failed > 0 && `, ${formatCount(failed)} failed`}
        </span>
      </button>
      {open && (
        <div className="mt-2">
          <EntryList items={items} />
        </div>
      )}
    </div>
  );
}

function ExchangeCard({ exchange, needle, onlyMine, cut }: { exchange: Exchange; needle: string; onlyMine: boolean; cut: boolean }) {
  const opener = exchange.opener && <Opener turn={exchange.opener.entry} aside={<Took exchange={exchange} />} />;
  if (onlyMine) {
    return opener;
  }
  if (needle !== "") {
    // Searching: what matches, in order, with the prompt it belongs to.
    return (
      <div className="space-y-2.5">
        {opener}
        <EntryList items={exchange.entries.filter((item) => entryMatches(item.entry, needle))} />
      </div>
    );
  }
  // The work is read as prompt, steps, answer. A long run of steps is folded so that the answer follows the prompt.
  const answerAt = exchange.answer ? exchange.entries.findIndex((item) => item.place === exchange.answer?.place) : -1;
  const steps = answerAt < 0 ? exchange.entries : exchange.entries.slice(0, answerAt);
  const rest = answerAt < 0 ? [] : exchange.entries.slice(answerAt);
  return (
    <div className="space-y-2.5">
      {opener ?? (
        <p className="px-3 text-xs text-dim italic">
          {cut ? "The beginning of this answer is not loaded yet." : "The work went on without a new prompt."}
          {exchange.steps.length > 0 && exchange.durationMs !== null && ` What is shown took ${formatDuration(exchange.durationMs)}.`}
        </p>
      )}
      {steps.length > FOLD_ABOVE ? <Fold items={steps} /> : steps.length > 0 && <EntryList items={steps} />}
      {rest.length > 0 && <EntryList items={rest} />}
    </div>
  );
}

interface SessionMessagesProps {
  /** The exchanges to show, in the order to show them. */
  exchanges: Exchange[];
  /** What is searched for, in lower case. Empty when nothing is. */
  needle: string;
  /** Show what the user typed and nothing else. */
  onlyMine: boolean;
  anchorOf: (exchange: Exchange) => number;
  /** The exchange whose beginning is not loaded yet, if any. */
  cutFirst: number | null;
}

/** A session to read: each prompt with the work that followed it and the answer. */
export function SessionMessages({ exchanges, needle, onlyMine, anchorOf, cutFirst }: SessionMessagesProps) {
  let lastDay = "";
  return (
    <ol aria-label="Entries" className="space-y-4">
      {exchanges.map((exchange) => {
        const day = exchange.startMs === null ? "" : formatTime(exchange.startMs).slice(0, 10);
        const newDay = day !== "" && day !== lastDay;
        if (day !== "") {
          lastDay = day;
        }
        return (
          <li key={anchorOf(exchange)}>
            {newDay && <p className="mb-2 border-b border-line/60 pb-1 text-[11px] font-medium tracking-wider text-dim">{day}</p>}
            <ExchangeCard exchange={exchange} needle={needle} onlyMine={onlyMine} cut={exchange.opener === null && exchange.first === cutFirst} />
          </li>
        );
      })}
    </ol>
  );
}
