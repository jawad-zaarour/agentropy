import { ChartNoAxesGantt, Info, Maximize2, MessagesSquare, Minimize2, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useWorkbench } from "../../app/workbench";
import { Badge } from "../../components/ui/Badge";
import { Button, IconButton } from "../../components/ui/Button";
import { Eyebrow } from "../../components/ui/Card";
import { Checkbox, Input } from "../../components/ui/Field";
import { Segmented, type SegmentOption } from "../../components/ui/Segmented";
import { errorText, readSession, readSessionBefore, type SessionPage } from "../../lib/api";
import { plural } from "../../lib/format";
import { entryMatches, SessionMessages } from "./SessionMessages";
import { firstPage, type Loaded, morePages, nextCursor, type Order, readShare } from "./sessionPages";
import { SpeakerContext, speakerOf } from "./sessionParts";
import { SessionTimeline } from "./SessionTimeline";
import { type Exchange, exchangesOf, totalsOf } from "./timeline";

interface SessionReaderProps {
  /** The session to read: an item of the last scan. */
  entityId: string;
  /** The tool the session belongs to. Left out: Claude. */
  provider?: string;
  /** Changes when the files may have changed: the conversation is read again. */
  reloadToken?: number;
  /** The conversation has the whole width of the window. */
  wide?: boolean;
  /** Give the conversation the whole width, or bring the list back. Left out where that cannot be done. */
  onToggleWide?: () => void;
}

/** How the conversation is shown: as a trace of where the time went, or as messages to read. */
type View = "timeline" | "messages";

const VIEWS: SegmentOption<View>[] = [
  { value: "timeline", label: "Timeline", icon: ChartNoAxesGantt },
  { value: "messages", label: "Messages", icon: MessagesSquare },
];

const ORDERS: SegmentOption<Order>[] = [
  { value: "newest", label: "Newest first" },
  { value: "oldest", label: "Oldest first" },
];

/** A long stretch of a transcript can hold nothing to show. This many empty pages are read through in one go. */
const EMPTY_PAGES = 8;

/** One page in the direction of `order`, from `cursor` on, read on until a page has something to show. */
async function readPage(id: string, order: Order, cursor: number | null): Promise<SessionPage> {
  const read = (at: number | null) => (order === "newest" ? readSessionBefore(id, at) : readSession(id, at ?? 0));
  const more = (page: SessionPage) => (order === "newest" ? (page.offset > 0 ? page.offset : null) : page.nextOffset);
  let page = await read(cursor);
  for (let hop = 0; hop < EMPTY_PAGES && page.turns.length === 0 && more(page) !== null; hop += 1) {
    const next = await read(more(page));
    page = {
      ...next,
      // The pages read through are part of this one: it starts where the first started and ends where the last ended.
      offset: order === "newest" ? next.offset : page.offset,
      nextOffset: order === "newest" ? page.nextOffset : next.nextOffset,
      masked: page.masked || next.masked,
      skippedLines: page.skippedLines + next.skippedLines,
    };
  }
  return page;
}

/** A choice that is remembered between visits. */
function useRemembered<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const saved = window.localStorage.getItem(key);
      return allowed.includes(saved as T) ? (saved as T) : fallback;
    } catch {
      return fallback;
    }
  });
  const choose = (next: T) => {
    setValue(next);
    try {
      window.localStorage.setItem(key, next);
    } catch {
      // Not remembered: the choice still holds until the app closes.
    }
  };
  return [value, choose];
}

function exchangeMatches(exchange: Exchange, needle: string, openerOnly: boolean): boolean {
  if (exchange.opener && entryMatches(exchange.opener.entry, needle)) {
    return true;
  }
  return !openerOnly && exchange.entries.some((item) => entryMatches(item.entry, needle));
}

/**
 * A session's conversation, a page at a time: what was typed, what Claude
 * answered, the tools that ran in between, and how long each took. Read-only.
 */
export function SessionReader({ entityId, provider, reloadToken = 0, wide = false, onToggleWide }: SessionReaderProps) {
  const { tools } = useWorkbench();
  const speaker = useMemo(() => speakerOf(provider, tools.find((tool) => tool.id === provider)?.name), [provider, tools]);
  const [view, setView] = useRemembered<View>("agentropy.session.view", "timeline", ["timeline", "messages"]);
  const [order, setOrder] = useRemembered<Order>("agentropy.session.order", "newest", ["newest", "oldest"]);
  const [mine, setMine] = useRemembered<"yes" | "no">("agentropy.session.onlyMine", "no", ["yes", "no"]);
  const onlyMine = mine === "yes";
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [busy, setBusy] = useState(true);
  /** Reading on to the other end of the conversation, page after page. */
  const [readingAll, setReadingAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState("");
  const [attempt, setAttempt] = useState(0);
  /** The read whose answer is still wanted. An older one is dropped when it arrives. */
  const wanted = useRef(0);

  useEffect(() => {
    wanted.current += 1;
    const mineRead = wanted.current;
    setLoaded(null);
    setError(null);
    setBusy(true);
    setReadingAll(false);
    readPage(entityId, order, null).then(
      (page) => {
        if (wanted.current === mineRead) {
          setLoaded(firstPage(page, order));
          setBusy(false);
        }
      },
      (reason: unknown) => {
        if (wanted.current === mineRead) {
          setError(errorText(reason));
          setBusy(false);
        }
      },
    );
    return () => {
      wanted.current += 1;
    };
  }, [entityId, reloadToken, attempt, order]);

  /** Read one more page, or with `all` every page that is left. */
  async function loadMore(all: boolean) {
    if (loaded === null || busy) {
      return;
    }
    let cursor = nextCursor(loaded, order);
    if (cursor === null) {
      return;
    }
    wanted.current += 1;
    const mineRead = wanted.current;
    setBusy(true);
    setReadingAll(all);
    setError(null);
    try {
      do {
        const page = await readPage(entityId, order, cursor);
        if (wanted.current !== mineRead) {
          return;
        }
        setLoaded((before) => (before === null ? before : morePages(before, page, order)));
        cursor = order === "newest" ? (page.offset > 0 ? page.offset : null) : page.nextOffset;
      } while (all && cursor !== null);
    } catch (reason) {
      if (wanted.current === mineRead) {
        setError(errorText(reason));
      }
    }
    if (wanted.current === mineRead) {
      setBusy(false);
      setReadingAll(false);
    }
  }

  /** Stop reading on. What is read stays. */
  function stop() {
    wanted.current += 1;
    setBusy(false);
    setReadingAll(false);
  }

  const needle = filter.trim().toLowerCase();
  const exchanges = useMemo(() => (loaded ? exchangesOf(loaded.entries, loaded.firstPlace) : []), [loaded]);
  const totals = useMemo(() => totalsOf(exchanges), [exchanges]);
  const shown = useMemo(() => {
    const kept = exchanges.filter((exchange) => (!onlyMine || exchange.mine) && (needle === "" || exchangeMatches(exchange, needle, onlyMine)));
    return order === "newest" ? kept.reverse() : kept;
  }, [exchanges, onlyMine, needle, order]);
  const matching = useMemo(
    () => (needle === "" || loaded === null ? 0 : loaded.entries.filter((entry) => entry.role !== "done" && entryMatches(entry, needle)).length),
    [loaded, needle],
  );

  // Read from the end, an exchange keeps its last entry while older ones arrive; read from the start, its first.
  const anchorOf = (exchange: Exchange) => (order === "newest" ? exchange.last : exchange.first);
  const more = loaded !== null && nextCursor(loaded, order) !== null;
  // Only a page read from the end can start in the middle of an answer whose prompt is still to come.
  const cutFirst = loaded !== null && loaded.olderBefore !== null && exchanges.length > 0 && exchanges[0].opener === null ? exchanges[0].first : null;
  const share = loaded === null ? null : readShare(loaded, order);
  const entryCount = loaded === null ? 0 : loaded.entries.filter((entry) => entry.role !== "done").length;

  return (
    <section aria-label="Conversation">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Eyebrow>Conversation</Eyebrow>
          <Badge>Read-only</Badge>
          <Badge tone="outline">Experimental</Badge>
          {loaded?.masked && <Badge tone="warn">Secrets masked</Badge>}
        </div>
        <div className="flex items-center gap-2">
          <Segmented label="How the conversation is shown" value={view} onChange={setView} options={VIEWS} size="sm" />
          {onToggleWide && (
            <IconButton
              icon={wide ? Minimize2 : Maximize2}
              label={wide ? "Show the list of sessions again" : "Give the conversation the whole width"}
              size="sm"
              variant="secondary"
              aria-pressed={wide}
              onClick={onToggleWide}
            />
          )}
        </div>
      </div>

      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <Segmented label="Which end comes first" value={order} onChange={setOrder} options={ORDERS} size="sm" />
        <div className="text-xs">
          <Checkbox checked={onlyMine} onChange={(checked) => setMine(checked ? "yes" : "no")}>
            <span className="text-xs">Only my prompts</span>
          </Checkbox>
        </div>
        {entryCount > 0 && (
          <Input
            type="search"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Find in what is loaded"
            aria-label="Find in the part of the conversation that is loaded"
            className="ml-auto h-7 w-full text-xs sm:w-52"
          />
        )}
      </div>

      {needle !== "" && (
        <p role="status" className="mb-2 text-[11px] text-dim">
          {matching} of {plural(entryCount, "loaded entry", "loaded entries")} match.
        </p>
      )}

      {loaded === null && error === null && (
        <div role="status" aria-label="Reading the conversation" className="space-y-2">
          <div className="skeleton h-12 w-full rounded-lg" />
          <div className="skeleton h-3 w-4/5" />
          <div className="skeleton h-3 w-3/5" />
        </div>
      )}

      {loaded !== null && entryCount === 0 && !more && (
        <p className="rounded-md bg-raised px-3 py-2.5 text-[13px] text-dim">Nothing readable was found in this transcript.</p>
      )}

      {loaded !== null && entryCount > 0 && shown.length === 0 && (
        <p className="rounded-md bg-raised px-3 py-2.5 text-[13px] text-dim">
          {needle !== "" ? "Nothing that is loaded matches." : "No prompt of yours is in what is loaded."}
          {more && " More of the conversation can be loaded below."}
        </p>
      )}

      {shown.length > 0 &&
        (view === "timeline" ? (
          // What is open is named by places, which mean something else in the other order.
          <SpeakerContext.Provider value={speaker}>
            <SessionTimeline key={order} exchanges={shown} totals={totals} complete={!more} anchorOf={anchorOf} cutFirst={cutFirst} />
          </SpeakerContext.Provider>
        ) : (
          <SpeakerContext.Provider value={speaker}>
            <SessionMessages key={order} exchanges={shown} needle={needle} onlyMine={onlyMine} anchorOf={anchorOf} cutFirst={cutFirst} />
          </SpeakerContext.Provider>
        ))}

      {error !== null && (
        <div role="alert" className="mt-3 flex flex-wrap items-center gap-3 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
          <span className="min-w-0 flex-1">{error}</span>
          <Button size="sm" icon={RefreshCw} onClick={() => (loaded === null ? setAttempt((count) => count + 1) : void loadMore(false))}>
            Try again
          </Button>
        </div>
      )}

      {loaded !== null && (
        <div className="mt-4 flex flex-wrap items-center gap-3 text-xs text-dim">
          {more ? (
            <>
              <Button size="sm" loading={busy && !readingAll} disabled={busy} onClick={() => void loadMore(false)}>
                {busy && !readingAll ? "Reading…" : order === "newest" ? "Load older" : "Load more"}
              </Button>
              {readingAll ? (
                <Button size="sm" onClick={stop}>
                  Stop
                </Button>
              ) : (
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void loadMore(true)}>
                  Load all
                </Button>
              )}
              {share !== null && (
                <span role={readingAll ? "status" : undefined}>
                  {readingAll ? "Reading… " : ""}
                  {share}% of the transcript read.
                </span>
              )}
            </>
          ) : (
            entryCount > 0 && <span>{order === "newest" ? "This is where the conversation starts." : "End of the conversation."}</span>
          )}
          {loaded.skippedLines > 0 && <span>{plural(loaded.skippedLines, "line")} could not be read and were passed over.</span>}
        </div>
      )}

      <p className="mt-4 flex gap-2 rounded-md bg-raised px-3 py-2 text-xs text-dim">
        <Info size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
        <span>
          {speaker.program} keeps conversations in a format of its own that can change with any release, so this view may miss things. Tool calls are
          shortened and thinking is left out. Times are the ones the transcript records. Keys and passwords are masked where they can be
          recognised; a secret typed into the conversation as plain words is shown as written.
        </span>
      </p>
    </section>
  );
}
