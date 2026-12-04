"use client";

import { useEffect, useRef, useState } from "react";
import { IconArrowLeft, IconFlag } from "@tabler/icons-react";
import type { ChatRoomId } from "@templ/chat/index";
import type { ChatPrincipalId } from "@templ/chat/principal";
import type { SupportAnswerReportItem } from "@templ/chat/support-quality";
import {
  readAnswerReports,
  markAnswerReportReviewed,
} from "@/lib/knowledge-client";
import { CommunityApiError } from "@/lib/community-client";
import { QUALITY_COPY as copy } from "@/lib/copy/quality";
import { InboxCaseRow } from "./inbox-case-row";
import styles from "./team-conversations.module.css";

type ReportView = "open" | "done";
type ReportPage = {
  scope: string;
  items: SupportAnswerReportItem[];
  next: string | null;
  error?: string;
};

const reportId = (item: SupportAnswerReportItem) =>
  `${item.thread}:${item.seq}:${item.message}`;
const day = (value: string) =>
  new Date(value).toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
  });
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : copy.error;

/** The report index is scoped to the signed staff account and independent of case-list pages. */
export function useCaseAnswerReports(
  room: ChatRoomId,
  account: ChatPrincipalId | undefined,
  enabled: boolean,
  view: ReportView,
  watchOpen: boolean,
) {
  const [attempt, setAttempt] = useState(0);
  const [page, setPage] = useState<ReportPage>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const identity = `${room}:${account}:${view}`;
  const visiblePages = useRef({ identity, count: 1 });
  const scope = `${identity}:${attempt}`;
  const current = enabled && page?.scope === scope ? page : undefined;
  useEffect(() => {
    if (!enabled || !account) return;
    const controller = new AbortController();
    async function readVisiblePages() {
      const count =
        visiblePages.current.identity === identity
          ? visiblePages.current.count
          : 1;
      visiblePages.current = { identity, count };
      const items = new Map<string, SupportAnswerReportItem>();
      let next: string | null = null;
      for (let index = 0; index < count; index++) {
        const page = await readAnswerReports(
          room,
          view,
          next ?? undefined,
          controller.signal,
        );
        for (const item of page.items) items.set(reportId(item), item);
        next = page.next;
        if (!next || controller.signal.aborted) break;
      }
      return { items: [...items.values()], next };
    }
    readVisiblePages().then(
      (data) => {
        if (!controller.signal.aborted) setPage({ scope, ...data });
      },
      (error) => {
        if (!controller.signal.aborted)
          setPage({ scope, items: [], next: null, error: errorText(error) });
      },
    );
    return () => controller.abort();
  }, [account, enabled, room, scope, view, identity]);

  useEffect(() => {
    if (!watchOpen || busy) return;
    let lastRead = Date.now();
    const refresh = () => {
      if (document.hidden || Date.now() - lastRead < 60_000) return;
      lastRead = Date.now();
      setAttempt((n) => n + 1);
    };
    const timer = window.setInterval(refresh, 60_000);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [watchOpen, busy, room, account]);

  async function update(
    work: (page: ReportPage) => Promise<ReportPage>,
    success = "",
  ) {
    if (!current || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const next = await work(current);
      setPage((saved) => (saved?.scope === next.scope ? next : saved));
      setNotice(success);
    } catch (error) {
      const accessEnded =
        error instanceof CommunityApiError &&
        [401, 403, 404].includes(error.status);
      setPage((saved) =>
        saved?.scope === scope
          ? {
              ...saved,
              ...(accessEnded ? { items: [], next: null } : {}),
              error: errorText(error),
            }
          : saved,
      );
    } finally {
      setBusy(false);
    }
  }

  function loadMore() {
    return update(async (shown) => {
      if (!shown.next) return shown;
      const data = await readAnswerReports(room, view, shown.next);
      if (visiblePages.current.identity === identity)
        visiblePages.current.count++;
      const items = new Map(shown.items.map((item) => [reportId(item), item]));
      for (const item of data.items) items.set(reportId(item), item);
      return { scope, items: [...items.values()], next: data.next };
    });
  }

  function markReviewed(item: SupportAnswerReportItem) {
    return update(async (shown) => {
      await markAnswerReportReviewed(room, account, item);
      return {
        ...shown,
        error: undefined,
        items: shown.items.filter((row) => reportId(row) !== reportId(item)),
      };
    }, copy.reportReviewed);
  }

  const groups = new Map<string, SupportAnswerReportItem[]>();
  for (const item of current?.items ?? []) {
    const existing = groups.get(item.thread);
    if (existing) existing.push(item);
    else groups.set(item.thread, [item]);
  }
  return {
    current,
    groups,
    busy,
    notice,
    loadMore,
    markReviewed,
    refresh: () => {
      setNotice("");
      setAttempt((n) => n + 1);
    },
  };
}

type Reports = ReturnType<typeof useCaseAnswerReports>;

export function ReportedCaseRow({
  items,
  selected,
  onOpen,
}: {
  items: SupportAnswerReportItem[];
  selected: boolean;
  onOpen: (id: string) => void;
}) {
  const first = items[0];
  const reason = items.find((item) => item.reason)?.reason;
  const label = reason ?? (first.issue ? "Chat problem" : `AI answer #${first.message}`);
  return (
    <InboxCaseRow
      label={label}
      avatar={<IconFlag size={19} aria-hidden="true" />}
      time={<time dateTime={first.reportedAt}>{day(first.reportedAt)}</time>}
      selected={selected}
      onOpen={() => onOpen(first.thread)}
    >
      <span className={styles.rowMeta}>
        <span className={styles.tag}>
          {items.length > 1
            ? `${items.length} ${items.some((item) => item.issue) ? "reports" : "reported answers"}`
            : first.issue ? "Chat problem" : "Reported answer"}
        </span>
      </span>
    </InboxCaseRow>
  );
}

export function ReportListStatus({ reports }: { reports: Reports }) {
  return reports.current?.error ? (
    <p className={styles.error} role="alert">
      {reports.current.error}{" "}
      <button
        type="button"
        className={styles.linkButton}
        onClick={reports.refresh}
      >
        {copy.retry}
      </button>
    </p>
  ) : null;
}

export function ReportedCaseList({
  reports,
  view,
  setView,
  selected,
  onOpen,
  onBack,
}: {
  reports: Reports;
  view: ReportView;
  setView: (view: ReportView) => void;
  selected: string | null;
  onOpen: (id: string) => void;
  onBack: () => void;
}) {
  return (
    <section
      id="answer-reports"
      className={styles.queue}
      aria-label="Reported answers"
    >
      <div className={styles.queueHead}>
        <h1>{copy.reportsTitle}</h1>
        <button
          type="button"
          className="button small secondary"
          onClick={onBack}
        >
          <IconArrowLeft size={15} aria-hidden="true" /> Cases
        </button>
      </div>
      <div
        className={styles.reportViews}
        role="group"
        aria-label="Report status"
      >
        {(["open", "done"] as const).map((value) => (
          <button
            key={value}
            type="button"
            className={`button small ${view === value ? "" : "secondary"}`}
            aria-pressed={value === view}
            disabled={reports.busy}
            onClick={() => setView(value)}
          >
            {copy.reportViews[value]}
          </button>
        ))}
      </div>
      <ReportListStatus reports={reports} />
      {!reports.current && <p role="status">Loading reports…</p>}
      {reports.current &&
        !reports.current.error &&
        !reports.groups.size &&
        !reports.current.next && (
          <p className={styles.note}>{copy.reportsEmpty[view]}</p>
        )}
      <div className={styles.listScroll}>
        <ul className={styles.list} aria-label="Cases with reported answers">
          {[...reports.groups].map(([thread, items]) => (
            <li key={thread} data-inbox-case={thread}>
              <ReportedCaseRow
                items={items}
                selected={selected === thread}
                onOpen={onOpen}
              />
              <ul
                className={styles.reportDetails}
                aria-label="Reports on this case"
              >
                {items.map((item) => (
                  <li key={reportId(item)}>
                    <p>
                      <strong>{item.issue ? "Chat problem" : `Answer #${item.message}`}</strong> ·{" "}
                      {copy.reportedOn(day(item.reportedAt))}
                    </p>
                    <p>{item.reason ?? copy.reportNoReason}</p>
                    {item.reviewedAt ? (
                      <p>{copy.reviewedOn(day(item.reviewedAt))}</p>
                    ) : (
                      <button
                        type="button"
                        className="button small secondary"
                        disabled={reports.busy}
                        onClick={() => void reports.markReviewed(item)}
                      >
                        {copy.markReviewed}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
        {reports.current?.next && (
          <button
            type="button"
            className={`button small secondary ${styles.more}`}
            disabled={reports.busy}
            onClick={() => void reports.loadMore()}
          >
            {copy.showMore}
          </button>
        )}
      </div>
      {reports.notice && (
        <p role="status" className={styles.note}>
          {reports.notice}
        </p>
      )}
    </section>
  );
}
