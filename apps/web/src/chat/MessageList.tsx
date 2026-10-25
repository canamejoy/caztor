import { useLayoutEffect, useRef } from "react";
import type { ChatItem, ChatTurn, TimelineEntry } from "@caztor/core";
import { Markdown } from "./Markdown.tsx";
import { ToolActivityCard } from "./ToolActivityCard.tsx";
import "./MessageList.css";

/** How close to the end the reader must be for new output to keep the view at the end. */
const STICK_DISTANCE_PX = 48;

interface MessageListProps {
  timeline: TimelineEntry[];
  /** A turn is streaming: screen readers hear the finished reply instead of every fragment. */
  busy?: boolean;
}

/** One item of a reply. Notices and errors are drawn by the parent through `renderNote`. */
function ReplyItem({ item }: { item: ChatItem }) {
  switch (item.kind) {
    case "text":
      return (
        <div className="message message--assistant">
          <Markdown text={item.text} />
        </div>
      );
    case "tool":
      return <ToolActivityCard tool={item} />;
    case "notice":
    case "error":
      return <p className="turn__note">{item.message}</p>;
  }
}

function Turn({ turn }: { turn: ChatTurn }) {
  const waiting = turn.status === "running" && turn.items.length === 0;
  return (
    <section className="turn">
      {turn.prompt === null ? null : <div className="message message--user">{turn.prompt}</div>}
      {turn.items.map((item, index) => (
        <ReplyItem key={item.kind === "text" ? `text-${item.id}` : item.kind === "tool" ? `tool-${item.toolId}` : `${item.kind}-${index}`} item={item} />
      ))}
      {waiting ? (
        <p className="turn__working" role="status">
          Working
        </p>
      ) : null}
    </section>
  );
}

/** The conversation as a log region. It follows new output while the reader is at the end and leaves them alone otherwise. */
export function MessageList({ timeline, busy = false }: MessageListProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);

  useLayoutEffect(() => {
    const element = scroller.current;
    if (element !== null && following.current) element.scrollTop = element.scrollHeight;
  });

  return (
    <div
      ref={scroller}
      className="message-list"
      role="log"
      aria-label="Conversation"
      aria-live="polite"
      aria-relevant="additions"
      aria-busy={busy}
      tabIndex={0}
      onScroll={(event) => {
        const element = event.currentTarget;
        following.current = element.scrollHeight - element.scrollTop - element.clientHeight <= STICK_DISTANCE_PX;
      }}
    >
      {timeline.map((entry) =>
        entry.kind === "turn" ? (
          <Turn key={entry.turn.key} turn={entry.turn} />
        ) : (
          <p key={entry.key} className="turn__note">
            {entry.message}
          </p>
        ),
      )}
    </div>
  );
}
