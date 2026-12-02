"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { IconRefresh } from "@tabler/icons-react";
import {
  SUPPORT_LIMITS,
  SUPPORT_REPORT_WINDOWS,
  type SupportReport,
  type SupportReportWindow,
} from "@templ/chat/support";
import {
  readSupportPulse,
  readSupportReport,
  type SupportPulseRead,
} from "@/lib/support-insights-client";
import { REPORT_WINDOW_LABELS, formatReplyTime } from "@/lib/copy/insights";
import { Card, PageHeader, Skeleton, Stat } from "@/components/ui/ui";
import type { WorkspaceContext } from "./support-workspace";
import styles from "./workspace.module.css";
import { useWorkspaceSectionFocus } from "./workspace-sections";

const AnswerReviews = dynamic(
  () =>
    import("./workspace-quality")
      .then((module) => module.QualityPage)
      .catch(() => ReviewsUnavailable),
  { loading: () => <Skeleton height={84} /> },
);
function ReviewsUnavailable() {
  return (
    <p role="alert">
      Answer reviews could not load. Reload this page to try again.
    </p>
  );
}
const natural = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const date = (value: unknown): value is string =>
  typeof value === "string" && Number.isFinite(Date.parse(value));
const replyTime = (value: number | null) =>
  value === null ? "No replies yet" : formatReplyTime(value);

function checkedReport(report: SupportReport, window: SupportReportWindow) {
  if (
    !report ||
    ![2, 3].includes(report.schemaVersion) ||
    report.window !== window ||
    !date(report.to) ||
    ![
      report.requests,
      report.unanswered,
      report.resolved,
      report.reopened,
    ].every(natural) ||
    ![report.medianFirstResponseMs, report.medianFirstReplyMs].every(
      (value) => value === null || natural(value),
    ) ||
    typeof report.complete !== "boolean" ||
    typeof report.truncated !== "boolean"
  )
    throw new Error("Reports could not load.");
  return report;
}

type Snapshot = {
  key: string;
  report?: SupportReport;
  pulse?: SupportPulseRead;
  error?: boolean;
};

/** Reports retain the worker's current role checks and measured time units. */
export function WorkspaceReports({ context }: { context: WorkspaceContext }) {
  const team =
    context.manager || context.status?.team ||
    context.state.viewer.permissions.includes("handleConversations");
  if (!context.account || !team)
    return null;
  return <Reports context={context} />;
}

function Reports({ context }: { context: WorkspaceContext }) {
  useWorkspaceSectionFocus(["answer-reviews"]);
  const quality = context.state.features?.quality === true;
  const lead = quality && (context.manager || context.state.viewer.permissions.includes("manageSupport"));
  const [reviewsOpen, setReviewsOpen] = useState(false);
  const [window, setWindow] = useState<SupportReportWindow>("30d");
  const [retry, setRetry] = useState(0);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const key = `${context.room}:${context.account}:${context.revision}:${lead}:${window}:${retry}`;
  const current = snapshot?.key === key ? snapshot : undefined;
  useEffect(() => {
    const controller = new AbortController();
    const load = lead
      ? readSupportReport(context.room, window, controller.signal).then(
          (report) => ({
            report: checkedReport(report, window),
          }),
        )
      : readSupportPulse(context.room, controller.signal).then((pulse) => {
          if (!date(pulse.at)) throw new Error("Reports could not load.");
          return { pulse };
        });
    void load.then(
      (data) => !controller.signal.aborted && setSnapshot({ key, ...data }),
      () => !controller.signal.aborted && setSnapshot({ key, error: true }),
    );
    return () => controller.abort();
  }, [context.room, lead, window, key]);

  const refresh = () => setRetry((value) => value + 1);
  const report = current?.report;
  const pulse = current?.pulse;
  const measuredAt = report?.to ?? pulse?.at;
  const waiting = (value: number | undefined, more?: boolean) =>
    natural(value) ? `${more ? "At least " : ""}${value}` : "Unavailable";
  return (
    <div className={styles.page}>
      <div className={styles.stack}>
        <PageHeader
          title={context.workspace.name}
          actions={<>
            {context.manager && <button type="button" className="button secondary" onClick={() => context.go("setup")}>Chat setup</button>}
            <button type="button" className="button" onClick={() => context.go("inbox")}>Open cases</button>
          </>}
        />
        <Card
          bodyClassName={styles.dashboardBody}
          title={lead ? "Support activity" : "Live workload"}
          actions={<div className={styles.dashboardControls}>
            <button
              type="button"
              className="button secondary"
              disabled={!current}
              onClick={refresh}
            >
              <IconRefresh aria-hidden="true" /> Refresh
            </button>
            {lead && (
              <div
                className={styles.reportWindows}
                role="group"
                aria-label="Report period"
              >
                {SUPPORT_REPORT_WINDOWS.map((period) => (
                  <button
                    key={period}
                    type="button"
                    aria-pressed={window === period}
                    onClick={() => setWindow(period)}
                  >
                    {period === "all"
                      ? "All retained"
                      : REPORT_WINDOW_LABELS[period]}
                  </button>
                ))}
              </div>
            )}
          </div>}
        >
          {!current ? (
            <div className={styles.grid3} aria-label="Loading report">
              {[0, 1, 2].map((item) => (
                <Skeleton key={item} height={84} />
              ))}
            </div>
          ) : current.error ? (
            <div className={styles.stack}>
              <p role="alert">Reports could not load. Try again.</p>
              <div>
                <button
                  type="button"
                  className="button secondary"
                  onClick={refresh}
                >
                  Try again
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className={styles.dashboardStats}>
                {report ? (
                  <>
                    <Stat label="Cases opened" value={report.requests} />
                    <Stat label="Resolved" value={report.resolved} />
                    <Stat
                      label="Waiting for reply"
                      value={report.unanswered}
                      hint="Now"
                    />
                    <Stat
                      label="First reply"
                      value={replyTime(report.medianFirstReplyMs)}
                      hint="Median, including AI"
                    />
                    <Stat
                      label="First human reply"
                      value={replyTime(report.medianFirstResponseMs)}
                      hint="Median"
                    />
                    <Stat label="Reopened" value={report.reopened} />
                  </>
                ) : (
                  <>
                    <Stat
                      label="Needs you"
                      value={waiting(pulse?.needsYou, pulse?.needsReplyMore)}
                    />
                    <Stat
                      label="AI is handling"
                      value={waiting(pulse?.aiHandling, pulse?.needsReplyMore)}
                    />
                    <Stat
                      label="Waiting on user"
                      value={waiting(
                        pulse?.waitingOnMember,
                        pulse?.waitingOnMemberMore,
                      )}
                    />
                  </>
                )}
              </div>
              {measuredAt && (
                <p className={styles.small}>
                  Updated{" "}
                  <time dateTime={measuredAt}>
                    {new Date(measuredAt).toLocaleString()}
                  </time>
                  .
                </p>
              )}
              {report && (
                <details className={styles.metricNotes}>
                  <summary>How these numbers work</summary>
                  <p>Counts and reply times cover cases opened in this period. Spam and test cases are excluded. Waiting for reply is the current count.</p>
                  <p>Resolved includes cases closed by your team or AI. A closed case alone does not tell you whether the answer helped.</p>
                </details>
              )}
              {report?.truncated && <p role="status" className={styles.small}>
                Counts cover the newest {SUPPORT_LIMITS.reportCaseScan.toLocaleString("en-US")} cases.
              </p>}
              {(report?.complete === false || pulse?.complete === false) && (
                <p role="status">Templ is still counting cases.</p>
              )}
            </>
          )}
        </Card>
        {quality && (
          <details id="answer-reviews" className={styles.reviewDetails}
            onToggle={event => setReviewsOpen(event.currentTarget.open)}>
            <summary>Case quality reviews</summary>
            {reviewsOpen && <AnswerReviews key={`${context.room}:${context.account}`} context={context} />}
          </details>
        )}
      </div>
    </div>
  );
}
