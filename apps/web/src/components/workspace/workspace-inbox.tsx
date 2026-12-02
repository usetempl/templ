"use client";

import { canManageWorkspace } from "@templ/chat/moderation-permissions";
import { useWorkspaceHash } from "./workspace-sections";
import { TeamConversationsPane } from "@/components/team-conversations";
import { StatusNotice } from "@/components/status-notice";
import type { WorkspaceContext } from "./support-workspace";
import type { EarlyCasePage } from "./workspace-reads";

export function WorkspaceInbox({
  context,
  conversation,
  firstCasePage,
}: {
  context: WorkspaceContext;
  conversation: string | null;
  firstCasePage?: EarlyCasePage;
}) {
  const reportsEnabled =
    context.state?.features?.quality === true &&
    context.state.features.aiAnswerReports === true &&
    canManageWorkspace(
      { ...context.state.viewer, isManager: context.manager },
      context.state.bots?.some((bot) => bot.principalId === context.account),
    );
  const reportsHash = useWorkspaceHash() === "#answer-reports";
  const showingReports = Boolean(
    context.account && reportsEnabled && reportsHash,
  );
  return (
    <>
      {/* Templ's incident notice, only while one is open. */}
      <StatusNotice />
      <TeamConversationsPane
        key={`${context.room}:${context.account}:${context.revision}:${reportsEnabled}:${showingReports}`}
        features={context.state?.features}
        reportNavigation={
          context.account && reportsEnabled
            ? {
                account: context.account,
                active: showingReports,
                go: (show) =>
                  context.go(
                    "inbox",
                    null,
                    show ? "answer-reports" : undefined,
                  ),
              }
            : undefined
        }
        room={context.room}
        communityName={context.workspace.name}
        view="team"
        visibility={context.workspace.visibility}
        revision={context.revision}
        initialConversation={conversation}
        firstCasePage={firstCasePage}
      />
    </>
  );
}
