import {
  DEFAULT_WORKSPACE_ID,
  type ProxyStatus,
  type ScriptDecodeResult,
  type SessionSummary,
} from "@aiproxy/shared-types";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";

import { PROXY_STATUS_QUERY_KEY } from "@/features/proxy-status/use-proxy-status";
import { SCRIPT_RULES_QUERY_KEY } from "@/lib/workspace-query-keys";
import { decodeSessionBody, findScriptDecoders, getBootstrapStatus } from "@/services/commands";
import { getImportedSessionDetail } from "./imported-sessions.store";
import { type DecodedBodyView, resolveDecodedBodyView } from "./components/decoded-body.helpers";
import { isWebSocketSession } from "./components/session-inspector.helpers";

export type DecodeStage = "request" | "response";

export type ScriptDecodeData = {
  result: ScriptDecodeResult;
  /** Display form of `result.decoded`, computed once per decode (up to 8 MB). */
  view: DecodedBodyView | null;
};

// Both keys sit under the rules center's ["script-rules", workspaceId] prefix
// (the backend matches decoders in the active workspace), so saving, toggling
// or deleting a script rule (which invalidates that prefix) re-resolves
// decoders and re-runs open decodes with the new code.

/** Active workspace from the proxy-status cache the app shell already polls (no extra poll). */
function useActiveWorkspaceIdFromCache(): string {
  const queryClient = useQueryClient();
  const { data } = useQuery<ProxyStatus>({
    enabled: false,
    // Disabled, so this observer only reads the cache; TanStack Query still wants a queryFn.
    queryFn: () => getBootstrapStatus(),
    queryKey: PROXY_STATUS_QUERY_KEY,
  });
  const workspaceId = data?.activeWorkspaceId ?? DEFAULT_WORKSPACE_ID;
  const previousWorkspaceId = useRef(workspaceId);

  useEffect(() => {
    const left = previousWorkspaceId.current;
    previousWorkspaceId.current = workspaceId;
    if (left === workspaceId) return;
    // The backend switches before this cache does, so calls made under the workspace we left
    // may have answered for the new one. Drop them; they run again when that workspace returns.
    for (const kind of ["session-decoders", "session-decode"]) {
      const queryKey = [...SCRIPT_RULES_QUERY_KEY, left, kind];
      void queryClient
        .cancelQueries({ queryKey })
        .then(() => queryClient.invalidateQueries({ queryKey, refetchType: "none" }));
    }
  }, [queryClient, workspaceId]);

  return workspaceId;
}

/** Which script rule (if any) can decode this session's request / response. */
export function useScriptDecoders(session: SessionSummary) {
  const workspaceId = useActiveWorkspaceIdFromCache();
  // Imported sessions are not in the backend store, so there is nothing to
  // decode against; WebSocket sessions have no single body.
  const decodable = !getImportedSessionDetail(session.id) && !isWebSocketSession(session);
  return useQuery({
    enabled: decodable,
    queryFn: () => findScriptDecoders(session.method, session.url),
    queryKey: [
      ...SCRIPT_RULES_QUERY_KEY,
      workspaceId,
      "session-decoders",
      session.method,
      session.url,
    ],
    // Matching is an in-memory lookup; re-check on every mount.
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

/**
 * Run the decode hook for one stage of a session; cached until rules change.
 * `decoderRuleId` is part of the key so a different matching rule (another
 * workspace, a reprioritized rule) decodes again instead of reusing a result.
 */
export function useScriptDecode(
  session: SessionSummary,
  stage: DecodeStage,
  decoderRuleId: string | null,
) {
  const workspaceId = useActiveWorkspaceIdFromCache();
  return useQuery({
    enabled: decoderRuleId !== null,
    queryFn: async (): Promise<ScriptDecodeData | null> => {
      const result = await decodeSessionBody(session.id, stage);
      if (!result) return null;
      return { result, view: result.decoded ? resolveDecodedBodyView(result.decoded) : null };
    },
    // finishedAt: an in-flight session is decoded again once it completes.
    queryKey: [
      ...SCRIPT_RULES_QUERY_KEY,
      workspaceId,
      "session-decode",
      session.id,
      stage,
      session.finishedAt,
      decoderRuleId,
    ],
    retry: false,
    staleTime: Infinity,
  });
}
