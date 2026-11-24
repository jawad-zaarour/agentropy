import { Bell, ChevronRight, User } from "lucide-react";
import { type FocusEvent, type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Badge } from "../../components/ui/Badge";
import { formatClock, formatCount, formatDuration, formatTime, plural } from "../../lib/format";
import { LeftOut, ToolDetail } from "./sessionParts";
import { shortGiven, tokensText } from "./sessionText";
import { barsOf, type Exchange, type Step, stepDuration, tickLabel, ticksFor, TIME_KINDS, type TimeKind, type Totals } from "./timeline";

type Part = TimeKind | "other";

const PART_NAME: Record<Part, string> = {
  thinking: "Thinking",
  writing: "Writing",
  tool: "Tool running",
  other: "Not accounted for",
};

/** The colour of each kind of time. The three chart colours are told apart by colour-blind readers too; the names are always written beside them. */
const PART_FILL: Record<Part, string> = {
  thinking: "bg-series-1",
  writing: "bg-series-3",
  tool: "bg-series-2",
  other: "bg-line-strong/45",
};

const PARTS: Part[] = [...TIME_KINDS, "other"];

/**
 * The kinds of time an exchange is shown to be made of. Time that no step
 * accounts for is left out while it is a rounding matter: a few milliseconds
 * between the last step and the end.
 */
function partsOf(exchange: Exchange): Part[] {
  const least = Math.max(1000, (exchange.durationMs ?? 0) * 0.01);
  return PARTS.filter((part) => exchange.time[part] > 0 && (part !== "other" || exchange.time.other >= least));
}

/** The columns of a step's row: what it is, how long it took, and its bar on the ruler. */
const STEP_COLUMNS = "grid grid-cols-[minmax(0,1fr)_3.75rem_minmax(4rem,36%)] items-center gap-x-2 @lg:grid-cols-[minmax(0,1fr)_4rem_minmax(4rem,48%)]";

function firstLine(text: string): string {
  return text.split("\n", 1)[0].trim();
}

/** What a step is called, and the few words that say which one it is. */
function stepName(step: Step, exchange: Exchange): { name: string; about: string } {
  if (step.kind === "tool") {
    return { name: step.entry.label ?? "Tool result", about: step.entry.text };
  }
  if (step.kind === "thinking") {
    return { name: "Thinking", about: "" };
  }
  return { name: exchange.answer?.place === step.place ? "Answer" : "Message", about: firstLine(step.entry.text) };
}

/** When a step happened and where its time went, in sentences. */
function stepFacts(step: Step, exchange: Exchange): string[] {
  const facts: string[] = [];
  const since = exchange.opener ? (exchange.mine ? "the prompt" : "the notice") : "the first step shown";
  if (step.from !== null) {
    const clock = exchange.startMs === null ? "" : `, at ${formatClock(exchange.startMs + step.from)}`;
    facts.push(step.from === 0 ? `Started with ${since}${clock}.` : `Started ${formatDuration(step.from)} after ${since}${clock}.`);
  }
  if (step.kind === "tool") {
    if (step.from !== null && step.called !== null && step.called > step.from) {
      facts.push(`Claude wrote the call for ${formatDuration(step.called - step.from)}.`);
    }
    if (step.called !== null && step.to !== null) {
      facts.push(`The tool ran for ${formatDuration(step.to - step.called)}. That includes any wait for your approval.`);
    } else {
      facts.push("No end is recorded for this call.");
    }
  } else {
    const took = stepDuration(step);
    if (took !== null) {
      facts.push(`It took ${formatDuration(took)}.`);
    }
    if (step.kind === "thinking" && step.entry.durationMs !== null) {
      facts.push(`The model reports ${formatDuration(step.entry.durationMs)} of thinking. The rest is the wait for it to start.`);
    }
  }
  return facts;
}

/** What the tooltip of a row says: the number first, then what it belongs to. */
interface TipContent {
  value: string;
  title: string;
  /** Where the time went, each with its colour. */
  parts: { part: Part; text: string }[];
  lines: string[];
}

interface Tip {
  content: TipContent;
  x: number;
  y: number;
  /** What was listed when the tooltip was made. Once something else is listed, it is out of date. */
  of: unknown;
}

function exchangeTip(exchange: Exchange): TipContent {
  const lines: string[] = [];
  if (exchange.tools > 0) {
    lines.push(`${plural(exchange.tools, "tool call")}${exchange.failed > 0 ? `, ${formatCount(exchange.failed)} failed` : ""}`);
  }
  if (exchange.tokens) {
    lines.push(tokensText(exchange.tokens));
  }
  if (exchange.interrupted) {
    lines.push("You interrupted it.");
  }
  return {
    value: formatDuration(exchange.durationMs),
    title: exchange.opener ? firstLine(exchange.opener.entry.text) : "Work without a prompt in what is loaded",
    parts: partsOf(exchange).map((part) => ({ part, text: `${PART_NAME[part]} ${formatDuration(exchange.time[part])}` })),
    lines,
  };
}

function stepTip(step: Step, exchange: Exchange): TipContent {
  const { name, about } = stepName(step, exchange);
  const lines = stepFacts(step, exchange);
  if (step.entry.failed) {
    lines.push("It failed.");
  }
  if (step.entry.tokens) {
    lines.push(`Response: ${tokensText(step.entry.tokens)}`);
  }
  return { value: formatDuration(stepDuration(step)), title: about ? `${name}: ${about}` : name, parts: [], lines };
}

/** The floating box that says what a row stands for. Placed beside the pointer, and kept inside the window. */
function TipBox({ tip }: { tip: Tip }) {
  const ref = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) {
      return;
    }
    const left = Math.max(8, Math.min(tip.x + 14, window.innerWidth - box.width - 8));
    const below = tip.y + 18;
    const top = below + box.height > window.innerHeight - 8 ? Math.max(8, tip.y - box.height - 12) : below;
    setPlace({ left, top });
  }, [tip]);

  return createPortal(
    <div
      ref={ref}
      role="tooltip"
      // Measured off-screen first, then placed: no flash at the wrong spot.
      style={place ?? { left: 0, top: 0, visibility: "hidden" }}
      className="pointer-events-none fixed z-50 max-w-xs rounded-lg border border-line bg-surface px-2.5 py-2 text-xs shadow-pop"
    >
      <p className="text-[13px] font-semibold">{tip.content.value}</p>
      <p className="line-clamp-2 break-words text-dim">{tip.content.title}</p>
      {tip.content.parts.length > 0 && (
        <ul className="mt-1.5 space-y-0.5">
          {tip.content.parts.map(({ part, text }) => (
            <li key={part} className="flex items-center gap-1.5">
              <span aria-hidden="true" className={`h-0.5 w-3 shrink-0 rounded-full ${PART_FILL[part]}`} />
              {text}
            </li>
          ))}
        </ul>
      )}
      {tip.content.lines.length > 0 && (
        <ul className="mt-1.5 space-y-0.5 text-dim">
          {tip.content.lines.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      )}
    </div>,
    document.body,
  );
}

/**
 * The handlers that show a row's tooltip under the pointer, and beside the
 * row when it has the keyboard focus. `listed` is what the rows are made
 * from: a tooltip made from an earlier list is not shown.
 */
function useTip(listed: unknown) {
  const [tip, setTip] = useState<Tip | null>(null);
  const shown = tip !== null && tip.of === listed ? tip : null;
  const showing = shown !== null;

  // The row scrolls away from under the pointer without the pointer leaving it.
  useEffect(() => {
    if (!showing) {
      return;
    }
    const hide = () => setTip(null);
    window.addEventListener("scroll", hide, true);
    return () => window.removeEventListener("scroll", hide, true);
  }, [showing]);

  const handlers = (content: () => TipContent) => ({
    onPointerEnter: (event: PointerEvent) => setTip({ content: content(), x: event.clientX, y: event.clientY, of: listed }),
    onPointerMove: (event: PointerEvent) => setTip({ content: content(), x: event.clientX, y: event.clientY, of: listed }),
    onPointerLeave: () => setTip(null),
    onFocus: (event: FocusEvent<HTMLElement>) => {
      // Only for the keyboard: a click focuses too, and the pointer already shows the tooltip.
      if (event.currentTarget.matches(":focus-visible")) {
        const box = event.currentTarget.getBoundingClientRect();
        setTip({ content: content(), x: box.left + box.width / 2, y: box.bottom - 12, of: listed });
      }
    },
    onBlur: () => setTip(null),
  });
  return { tip: shown, handlers };
}

/** An exchange's time as one thin bar: as long as the exchange took, split into what the time went to. */
function SummaryBar({ exchange, longestMs }: { exchange: Exchange; longestMs: number }) {
  const duration = exchange.durationMs ?? 0;
  if (duration <= 0 || longestMs <= 0) {
    return <span className="block h-2" />;
  }
  const parts = partsOf(exchange);
  return (
    <span className="block h-2">
      <span className="flex h-2 gap-0.5" style={{ width: `max(${((duration / longestMs) * 100).toFixed(2)}%, 4px)` }}>
        {parts.map((part) => (
          <span key={part} className={`h-full min-w-px rounded-full ${PART_FILL[part]}`} style={{ flexGrow: exchange.time[part], flexBasis: 0 }} />
        ))}
      </span>
    </span>
  );
}

/** The marks of the ruler above an exchange's steps. */
function Ruler({ ticks, durationMs }: { ticks: number[]; durationMs: number }) {
  return (
    <div className={`${STEP_COLUMNS} px-1 text-[10px] text-dim`} aria-hidden="true">
      <span />
      <span className="text-right">took</span>
      <span className="relative block h-4">
        {ticks.map((tick) => {
          const share = (tick / durationMs) * 100;
          // A label near the end is written leftwards from its mark, so that it stays on the ruler.
          return (
            <span key={tick} className="absolute top-0 whitespace-nowrap" style={share > 75 ? { right: `${100 - share}%` } : { left: `${share}%` }}>
              {tickLabel(tick)}
            </span>
          );
        })}
      </span>
    </div>
  );
}

function StepRow({
  step,
  exchange,
  ticks,
  open,
  onToggle,
  tipHandlers,
}: {
  step: Step;
  exchange: Exchange;
  ticks: number[];
  open: boolean;
  onToggle: () => void;
  tipHandlers: ReturnType<typeof useTip>["handlers"];
}) {
  const duration = exchange.durationMs ?? 0;
  const { name, about } = stepName(step, exchange);
  const bars = barsOf(step, duration);
  const fill = PART_FILL[step.kind];
  return (
    <li className="[contain-intrinsic-size:auto_22px] [content-visibility:auto]">
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className={`${STEP_COLUMNS} w-full rounded px-1 py-[3px] text-left text-xs hover:bg-raised ${open ? "bg-raised" : ""}`}
        {...tipHandlers(() => stepTip(step, exchange))}
      >
        <span className="flex min-w-0 items-center gap-1.5">
          <span aria-hidden="true" className={`h-2 w-2 shrink-0 rounded-full ${fill}`} />
          <span className="shrink-0 font-medium">{name}</span>
          {about && <span className="min-w-0 truncate text-dim">{step.kind === "tool" ? shortGiven(about) : about}</span>}
          {step.entry.failed && <Badge tone="danger">{step.kind === "tool" ? "Failed" : "Error"}</Badge>}
        </span>
        <span className="text-right text-dim">{formatDuration(stepDuration(step))}</span>
        <span className="relative block h-3.5">
          {ticks.map((tick) => (
            <span key={tick} aria-hidden="true" className="absolute inset-y-0 w-px bg-line" style={{ left: `${(tick / Math.max(1, duration)) * 100}%` }} />
          ))}
          {bars.map((bar, index) => {
            // Claude writing the call and the tool running touch: two pixels of the row show between them.
            const touchesNext = index < bars.length - 1;
            return (
              <span
                key={bar.kind}
                aria-hidden="true"
                className={`absolute top-[3px] h-2 rounded-full ${PART_FILL[bar.kind]}`}
                style={{
                  left: `min(${(bar.left * 100).toFixed(3)}%, calc(100% - 2px))`,
                  width: touchesNext ? `max(calc(${(bar.width * 100).toFixed(3)}% - 2px), 2px)` : `max(${(bar.width * 100).toFixed(3)}%, 2px)`,
                }}
              />
            );
          })}
        </span>
      </button>
      {open && (
        <div className="mt-1 mb-2 ml-3.5 rounded-md border border-line p-2.5 text-xs">
          <ul className="mb-2 space-y-0.5 text-dim">
            {stepFacts(step, exchange).map((fact) => (
              <li key={fact}>{fact}</li>
            ))}
          </ul>
          {step.kind === "tool" && <ToolDetail turn={step.entry} />}
          {step.kind === "writing" && (
            <>
              <p className="text-[13px] leading-relaxed break-words whitespace-pre-wrap">{step.entry.text}</p>
              <LeftOut count={step.entry.omitted} />
            </>
          )}
          {step.kind === "thinking" && <p className="text-dim">What Claude thought is not shown.</p>}
          {step.entry.tokens && <p className="mt-2 text-dim">The response this step ends used {tokensText(step.entry.tokens)}.</p>}
        </div>
      )}
    </li>
  );
}

/** What an opened exchange shows: the prompt in full, where the time went, and every step on a ruler. */
function ExchangePanel({ exchange, tipHandlers }: { exchange: Exchange; tipHandlers: ReturnType<typeof useTip>["handlers"] }) {
  const [openSteps, setOpenSteps] = useState<Set<number>>(() => new Set());
  const duration = exchange.durationMs ?? 0;
  const ticks = useMemo(() => ticksFor(duration), [duration]);
  const facts = [
    `Took ${formatDuration(exchange.durationMs)}`,
    ...partsOf(exchange).map((part) => `${PART_NAME[part].toLowerCase()} ${formatDuration(exchange.time[part])}`),
  ];
  // Claude Code's own count leaves out the time a prompt waited behind the work before it.
  const reported = exchange.reportedMs !== null && exchange.durationMs !== null && Math.abs(exchange.reportedMs - exchange.durationMs) > 2000 ? exchange.reportedMs : null;

  function toggle(place: number) {
    setOpenSteps((before) => {
      const next = new Set(before);
      if (!next.delete(place)) {
        next.add(place);
      }
      return next;
    });
  }

  return (
    <div className="mt-1 mb-3 ml-[11px] space-y-2 border-l border-line pl-3">
      {exchange.opener && (
        <div>
          <p className="max-h-40 overflow-auto rounded-md bg-raised px-2.5 py-2 text-[13px] leading-relaxed break-words whitespace-pre-wrap">
            {exchange.opener.entry.text}
          </p>
          <LeftOut count={exchange.opener.entry.omitted} />
        </div>
      )}
      <p className="text-xs text-dim">
        {facts.join(" · ")}
        {exchange.tools > 0 && ` · ${plural(exchange.tools, "tool call")}`}
        {exchange.failed > 0 && ` · ${formatCount(exchange.failed)} failed`}
        {exchange.tokens && ` · ${tokensText(exchange.tokens)}`}
        {reported !== null && `. Claude Code counts ${formatDuration(reported)}: without the wait before it started.`}
        {!exchange.finished && exchange.steps.length > 0 && ". No end is recorded: the time runs to the last step."}
      </p>
      {exchange.steps.length === 0 ? (
        <p className="text-xs text-dim">{exchange.opener ? "No work is recorded after this." : "Nothing with a time is recorded here."}</p>
      ) : (
        <div>
          {duration > 0 && <Ruler ticks={ticks} durationMs={duration} />}
          <ol aria-label="Steps" className="space-y-px">
            {exchange.steps.map((step) => (
              <StepRow
                key={step.place}
                step={step}
                exchange={exchange}
                ticks={duration > 0 ? ticks : []}
                open={openSteps.has(step.place)}
                onToggle={() => toggle(step.place)}
                tipHandlers={tipHandlers}
              />
            ))}
          </ol>
        </div>
      )}
    </div>
  );
}

interface SessionTimelineProps {
  /** The exchanges to list, in the order to list them. */
  exchanges: Exchange[];
  /** What everything that is loaded adds up to. Bars are drawn against its longest exchange. */
  totals: Totals;
  /** True when the whole conversation is loaded. */
  complete: boolean;
  /** Names an exchange in a way that stays the same while more is loaded. */
  anchorOf: (exchange: Exchange) => number;
  /** The exchange whose beginning is not loaded yet, if any. */
  cutFirst: number | null;
}

/**
 * A session as a trace: one row for each prompt with how long the work on it
 * took, and, opened, every step of that work on a ruler of its own.
 */
export function SessionTimeline({ exchanges, totals, complete, anchorOf, cutFirst }: SessionTimelineProps) {
  // Nothing chosen yet: the first exchange listed is open.
  const [chosen, setChosen] = useState<Set<number> | null>(null);
  const { tip, handlers } = useTip(exchanges);
  const open = chosen ?? new Set(exchanges.length > 0 ? [anchorOf(exchanges[0])] : []);

  function toggle(anchor: number) {
    // From what is chosen now, not from what was drawn last: two clicks in a row both count.
    setChosen((before) => {
      const next = new Set(before ?? open);
      if (!next.delete(anchor)) {
        next.add(anchor);
      }
      return next;
    });
  }

  const span =
    totals.startMs !== null && totals.endMs !== null
      ? formatTime(totals.startMs).slice(0, 10) === formatTime(totals.endMs).slice(0, 10)
        ? `${formatTime(totals.startMs)} to ${formatTime(totals.endMs).slice(11)}`
        : `${formatTime(totals.startMs)} to ${formatTime(totals.endMs)}`
      : null;

  let lastDay = "";

  return (
    <div>
      <p className="mb-2 text-xs text-dim">
        <span className="font-medium text-fg">{complete ? "The whole session" : "What is loaded"}:</span> {plural(totals.prompts, "prompt")}, Claude worked{" "}
        {formatDuration(totals.workedMs)}
        {span && `, ${span}`}.
      </p>
      <ul aria-label="What the colours mean" className="mb-1 flex flex-wrap gap-x-3 gap-y-1 text-[11px] text-dim">
        {PARTS.map((part) => (
          <li key={part} className="flex items-center gap-1.5">
            <span aria-hidden="true" className={`h-2 w-3 rounded-full ${PART_FILL[part]}`} />
            {PART_NAME[part]}
          </li>
        ))}
      </ul>
      <p className="mb-2 text-[11px] text-dim">Bars are measured against the longest answer loaded. Open a prompt for its steps, and a step for its details.</p>

      <ol aria-label="Prompts" className="space-y-0.5">
        {exchanges.map((exchange) => {
          const anchor = anchorOf(exchange);
          // The day is written once, above the first exchange of that day.
          const day = exchange.startMs === null ? "" : formatTime(exchange.startMs).slice(0, 10);
          const newDay = day !== "" && day !== lastDay;
          if (day !== "") {
            lastDay = day;
          }
          const isOpen = open.has(anchor);
          const cut = exchange.opener === null && exchange.first === cutFirst;
          const Icon = exchange.mine ? User : Bell;
          return (
            <li key={anchor}>
              {newDay && <p className="mt-2 mb-1 border-b border-line/60 pb-1 text-[11px] font-medium tracking-wider text-dim">{day}</p>}
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={() => toggle(anchor)}
                className={`grid w-full grid-cols-[14px_minmax(0,1fr)] items-center gap-x-2 gap-y-1 rounded-md px-1.5 py-1.5 text-left hover:bg-raised ${
                  isOpen ? "bg-raised" : ""
                }`}
                {...handlers(() => exchangeTip(exchange))}
              >
                <ChevronRight size={13} aria-hidden="true" className={`shrink-0 text-dim transition-transform duration-150 ${isOpen ? "rotate-90" : ""}`} />
                <span className="flex min-w-0 items-baseline gap-2">
                  <span className={`min-w-0 flex-1 truncate text-[13px] ${exchange.opener && exchange.mine ? "" : "text-dim"}`}>
                    {exchange.opener
                      ? firstLine(exchange.opener.entry.text)
                      : cut
                        ? "The beginning of this answer is not loaded yet"
                        : "Claude went on without a new prompt"}
                  </span>
                  <span className="shrink-0 text-xs whitespace-nowrap">{exchange.steps.length > 0 ? formatDuration(exchange.durationMs) : ""}</span>
                </span>
                <span />
                <span className="flex min-w-0 items-center gap-2">
                  <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-dim">
                    {exchange.opener && <Icon size={11} aria-hidden="true" />}
                    {exchange.opener && <span>{exchange.mine ? "You" : (exchange.opener.entry.label ?? "Notice")}</span>}
                    {exchange.startMs !== null && (
                      <time dateTime={new Date(exchange.startMs).toISOString()} title={formatTime(exchange.startMs)}>
                        {formatClock(exchange.startMs)}
                      </time>
                    )}
                    {exchange.interrupted && <Badge tone="warn">Interrupted</Badge>}
                    {exchange.failed > 0 && <Badge tone="danger">{formatCount(exchange.failed)} failed</Badge>}
                  </span>
                  <span className="min-w-12 flex-1">
                    <SummaryBar exchange={exchange} longestMs={totals.longestMs} />
                  </span>
                </span>
              </button>
              {isOpen && <ExchangePanel exchange={exchange} tipHandlers={handlers} />}
            </li>
          );
        })}
      </ol>
      {tip && <TipBox tip={tip} />}
    </div>
  );
}
