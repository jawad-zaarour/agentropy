import { Bot, ChevronRight, Info, RefreshCw, User, Wrench } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { Badge } from "../../components/ui/Badge";
import { Button } from "../../components/ui/Button";
import { Eyebrow } from "../../components/ui/Card";
import { Input } from "../../components/ui/Field";
import { errorText, readSession, type SessionPage, type SessionTurn } from "../../lib/api";
import { formatTime, plural } from "../../lib/format";

interface SessionReaderProps {
  /** The session to read: an item of the last scan. */
  entityId: string;
  /** Changes when the files may have changed: the conversation is read again from the start. */
  reloadToken?: number;
}

/** What has been read of a conversation so far. */
interface Loaded {
  turns: SessionTurn[];
  /** Where the next page starts in the transcript; null at its end. */
  nextOffset: number | null;
  totalBytes: number;
  masked: boolean;
  skippedLines: number;
}

/** A long stretch of a transcript can hold nothing to show. This many empty pages are read through in one go. */
const EMPTY_PAGES = 8;

/** Read from `offset` on, until a page has something to show or the transcript ends. */
async function readOn(id: string, offset: number): Promise<SessionPage> {
  let page = await readSession(id, offset);
  for (let hop = 0; hop < EMPTY_PAGES && page.turns.length === 0 && page.nextOffset !== null; hop += 1) {
    const next = await readSession(id, page.nextOffset);
    page = { ...next, masked: page.masked || next.masked, skippedLines: page.skippedLines + next.skippedLines };
  }
  return page;
}

function matches(turn: SessionTurn, needle: string): boolean {
  return `${turn.label ?? ""}\n${turn.text}\n${turn.result ?? ""}`.toLowerCase().includes(needle);
}

/** The local `YYYY-MM-DD HH:MM` of a record, or null when the transcript gives no usable time. */
function localTime(at: string | null): string | null {
  const ms = at === null ? Number.NaN : Date.parse(at);
  return Number.isFinite(ms) ? formatTime(ms) : null;
}

/** The time of day at the end of an entry's first line. The date is in the tooltip and in the day headings. */
function Stamp({ at }: { at: string | null }) {
  const full = localTime(at);
  if (full === null || at === null) {
    return null;
  }
  return (
    <time dateTime={at} title={full} className="ml-auto shrink-0 pl-2 text-[11px] font-normal text-dim">
      {full.slice(11)}
    </time>
  );
}

function LeftOut({ count }: { count: number }) {
  if (count <= 0) {
    return null;
  }
  return <p className="mt-1 text-[11px] text-dim">{plural(count, "more character")} not shown.</p>;
}

const SPEECH = "text-[13px] leading-relaxed break-words whitespace-pre-wrap";
const WHO = "mb-1 flex items-center gap-1.5 text-xs font-medium";

/** A tool the assistant called. One quiet line; what came back opens underneath. */
function ToolLine({ turn }: { turn: SessionTurn }) {
  const result = turn.result ?? "";
  const line = (
    <>
      <Wrench size={12} aria-hidden="true" className="shrink-0" />
      <span className="shrink-0 font-medium text-fg">{turn.label ?? "Tool result"}</span>
      {turn.text && (
        <span className="min-w-0 truncate" title={turn.text}>
          {turn.text}
        </span>
      )}
      {turn.failed && <Badge tone="danger">Failed</Badge>}
      <Stamp at={turn.timestamp} />
    </>
  );
  if (result === "" && turn.text === "") {
    return <p className="flex items-center gap-1.5 py-0.5 pr-3 pl-[30px] text-xs text-dim">{line}</p>;
  }
  // The line is cut to fit; opened, it shows what the tool was given in full, and what came back.
  return (
    <details className="group px-3 text-xs text-dim">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded py-0.5 hover:text-fg [&::-webkit-details-marker]:hidden">
        <ChevronRight size={12} aria-hidden="true" className="shrink-0 transition-transform duration-150 group-open:rotate-90" />
        {line}
      </summary>
      <div className="mt-1 ml-[18px] space-y-1.5">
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
      </div>
    </details>
  );
}

/** One entry. Who it comes from is always written out; the box and the icon only add to that. */
function Turn({ turn }: { turn: SessionTurn }) {
  switch (turn.role) {
    case "user":
      return (
        <div className="rounded-lg border border-line bg-raised px-3 py-2.5">
          <p className={WHO}>
            <User size={13} aria-hidden="true" />
            You
            <Stamp at={turn.timestamp} />
          </p>
          <p className={SPEECH}>{turn.text}</p>
          <LeftOut count={turn.omitted} />
        </div>
      );
    case "assistant":
      return (
        <div className="px-3 py-1">
          <p className={WHO}>
            <Bot size={13} aria-hidden="true" />
            Claude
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
            <Stamp at={turn.timestamp} />
          </p>
          {turn.text !== "" && <p className="mt-0.5 break-words whitespace-pre-wrap italic">{turn.text}</p>}
          <LeftOut count={turn.omitted} />
        </div>
      );
  }
}

/**
 * A session's conversation, a page at a time: what was typed, what Claude
 * answered, and the tools that ran in between. Read-only.
 */
export function SessionReader({ entityId, reloadToken = 0 }: SessionReaderProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [attempt, setAttempt] = useState(0);
  /** The read whose answer is still wanted. An older one is dropped when it arrives. */
  const wanted = useRef(0);

  useEffect(() => {
    wanted.current += 1;
    const mine = wanted.current;
    setLoaded(null);
    setError(null);
    setBusy(true);
    readOn(entityId, 0).then(
      (page) => {
        if (wanted.current === mine) {
          setLoaded({ turns: page.turns, nextOffset: page.nextOffset, totalBytes: page.totalBytes, masked: page.masked, skippedLines: page.skippedLines });
          setBusy(false);
        }
      },
      (reason: unknown) => {
        if (wanted.current === mine) {
          setError(errorText(reason));
          setBusy(false);
        }
      },
    );
    return () => {
      wanted.current += 1;
    };
  }, [entityId, reloadToken, attempt]);

  function loadMore() {
    if (loaded === null || loaded.nextOffset === null || busy) {
      return;
    }
    wanted.current += 1;
    const mine = wanted.current;
    setBusy(true);
    setError(null);
    readOn(entityId, loaded.nextOffset).then(
      (page) => {
        if (wanted.current !== mine) {
          return;
        }
        setLoaded((before) =>
          before === null
            ? before
            : {
                turns: [...before.turns, ...page.turns],
                nextOffset: page.nextOffset,
                totalBytes: page.totalBytes,
                masked: before.masked || page.masked,
                skippedLines: before.skippedLines + page.skippedLines,
              },
        );
        setBusy(false);
      },
      (reason: unknown) => {
        if (wanted.current === mine) {
          setError(errorText(reason));
          setBusy(false);
        }
      },
    );
  }

  const needle = filter.trim().toLowerCase();
  const turns = useMemo(() => loaded?.turns ?? [], [loaded]);
  // Each entry keeps its place in the conversation as its key, so an opened tool line stays with its entry while filtering.
  const shown = useMemo(
    () => turns.map((turn, place) => ({ turn, place })).filter(({ turn }) => needle === "" || matches(turn, needle)),
    [turns, needle],
  );
  const readShare =
    loaded !== null && loaded.nextOffset !== null && loaded.totalBytes > 0 ? Math.min(99, Math.floor((loaded.nextOffset / loaded.totalBytes) * 100)) : null;

  let lastDay = "";

  return (
    <section aria-label="Conversation">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Eyebrow>Conversation</Eyebrow>
          <Badge>Read-only</Badge>
          <Badge tone="outline">Experimental</Badge>
          {loaded?.masked && <Badge tone="warn">Secrets masked</Badge>}
        </div>
        {turns.length > 0 && (
          <Input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find in what is loaded"
            aria-label="Find in the part of the conversation that is loaded"
            className="h-7 w-full text-xs sm:w-56"
          />
        )}
      </div>

      <p className="mb-3 flex gap-2 rounded-md bg-raised px-3 py-2 text-xs text-dim">
        <Info size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>
          Claude Code keeps conversations in an internal format that can change with any release, so this view may miss things. Tool calls are
          shortened and thinking is left out. Keys and passwords are masked where they can be recognised; a secret typed into the conversation
          as plain words is shown as written.
        </span>
      </p>

      {needle !== "" && (
        <p role="status" className="mb-2 text-[11px] text-dim">
          {shown.length} of {plural(turns.length, "loaded entry", "loaded entries")} match.
        </p>
      )}

      {loaded === null && error === null && (
        <div role="status" aria-label="Reading the conversation" className="space-y-2">
          <div className="skeleton h-12 w-full rounded-lg" />
          <div className="skeleton h-3 w-4/5" />
          <div className="skeleton h-3 w-3/5" />
        </div>
      )}

      {loaded !== null && turns.length === 0 && loaded.nextOffset === null && (
        <p className="rounded-md bg-raised px-3 py-2.5 text-[13px] text-dim">Nothing readable was found in this transcript.</p>
      )}

      {shown.length > 0 && (
        <ol aria-label="Entries" className="space-y-2.5">
          {shown.map(({ turn, place }) => {
            const day = localTime(turn.timestamp)?.slice(0, 10) ?? "";
            const newDay = day !== "" && day !== lastDay;
            if (day !== "") {
              lastDay = day;
            }
            return (
              <li key={place}>
                {newDay && <p className="mb-2 border-b border-line/60 pb-1 text-[11px] font-medium tracking-wider text-dim">{day}</p>}
                <Turn turn={turn} />
              </li>
            );
          })}
        </ol>
      )}

      {error !== null && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
          <span className="min-w-0 flex-1">{error}</span>
          <Button size="sm" icon={RefreshCw} onClick={() => (loaded === null ? setAttempt((count) => count + 1) : loadMore())}>
            Try again
          </Button>
        </div>
      )}

      {loaded !== null && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-dim">
          {loaded.nextOffset !== null ? (
            <>
              <Button size="sm" loading={busy} onClick={loadMore}>
                {busy ? "Reading…" : "Load more"}
              </Button>
              {readShare !== null && <span>{readShare}% of the transcript read.</span>}
            </>
          ) : (
            turns.length > 0 && <span>End of the conversation.</span>
          )}
          {loaded.skippedLines > 0 && <span>{plural(loaded.skippedLines, "line")} could not be read and were passed over.</span>}
        </div>
      )}
    </section>
  );
}
